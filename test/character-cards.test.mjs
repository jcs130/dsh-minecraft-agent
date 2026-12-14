import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { CharacterCards, parseExternalCard, pngTextChunks, EXPORT_SCHEMA } from '../src/character-cards.mjs';
import { renderPersona } from '../src/profile-settings.mjs';

const tmp = () => mkdtemp(join(tmpdir(), 'dsh-cards-'));
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body) >>> 0);
  return Buffer.concat([len, body, crc]);
}
function png(width, height, texts) {
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr),
    ...Object.entries(texts).map(([k, v]) => chunk('tEXt', Buffer.concat([Buffer.from(k, 'latin1'), Buffer.from([0]), Buffer.from(v, 'latin1')]))),
    chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

test('cards persist persona, survive reloads and keep a stable memory identity', async () => {
  const dir = await tmp();
  try {
    const cards = new CharacterCards(dir);
    const card = cards.create({ name: '可米', personality: '好奇、谨慎', backstory: '来自村庄', initialMemory: '喜欢洞穴', skinModel: 'slim' },
      { memoryAgentId: 'dsh:legacy-account' });
    assert.equal(card.memoryAgentId, 'dsh:legacy-account');
    const reloaded = new CharacterCards(dir).read(card.id);
    assert.equal(reloaded.name, '可米'); assert.equal(reloaded.skinModel, 'slim'); assert.equal(reloaded.memoryAgentId, 'dsh:legacy-account');
    const fresh = cards.create({ name: '新角色' });
    assert.equal(fresh.memoryAgentId, 'char:' + fresh.id);
    const updated = cards.update(card.id, { personality: '更大胆', memoryAgentId: 'ignored' });
    assert.equal(updated.personality, '更大胆'); assert.equal(updated.memoryAgentId, 'dsh:legacy-account');
    assert.deepEqual(cards.list().map(c => c.id).sort(), [card.id, fresh.id].sort());
    const copy = cards.duplicate(card.id);
    assert.notEqual(copy.memoryAgentId, card.memoryAgentId); assert.match(copy.name, /副本/);
    cards.remove(fresh.id); assert.equal(cards.read(fresh.id), null);
    assert.throws(() => cards.read('../escape') ?? cards.dir('../escape'), /INVALID_CHARACTER/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('cross-session memory deduplicates, caps, forgets and renders a bounded prompt', async () => {
  const dir = await tmp();
  try {
    const cards = new CharacterCards(dir), card = cards.create({ name: 'A' });
    cards.remember(card.id, { kind: 'relationship', text: '主人叫小李，喜欢一起建房子' });
    const again = cards.remember(card.id, { kind: 'relationship', text: '主人叫小李，喜欢一起建房子' });
    assert.equal(cards.memory(card.id).entries.length, 1);
    cards.remember(card.id, { kind: 'plan', text: '约定周末一起去下界' });
    assert.throws(() => cards.remember(card.id, { kind: 'bogus', text: 'x' }), /INVALID_MEMORY/);
    assert.throws(() => cards.remember(card.id, { kind: 'event', text: '   ' }), /INVALID_MEMORY/);
    assert.equal(cards.forget(card.id, again.id), true);
    assert.equal(cards.forget(card.id, again.id), false);
    assert.deepEqual(cards.memory(card.id).entries.map(e => e.kind), ['plan']);
    for (let i = 0; i < 230; i++) cards.remember(card.id, { kind: 'event', text: `经历 ${i}` });
    assert.equal(cards.memory(card.id).entries.length, 200);
    const rendered = cards.renderMemory(card.id, 300);
    assert.ok(rendered.length <= 400); assert.match(rendered, /经历 229/);
    const persona = renderPersona('A', { personality: '直率' }, '人物与关系：\n- 主人叫小李');
    assert.match(persona, /角色长期记忆/); assert.match(persona, /character_memory/);
    assert.doesNotMatch(renderPersona('A', { personality: '直率' }, ''), /角色长期记忆/);
    assert.match(renderPersona('A', { personality: '直率' }, ''), /character_memory/);
    assert.doesNotMatch(renderPersona('A', { personality: '直率' }), /character_memory/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('DSH export round-trips persona, memory and a 64x64 skin into a new independent card', async () => {
  const dir = await tmp();
  try {
    const cards = new CharacterCards(dir), card = cards.create({ name: '可米', personality: 'P', backstory: 'B', initialMemory: 'M' });
    cards.remember(card.id, { kind: 'preference', text: '喜欢蓝色' });
    const skin = png(64, 64, {}); cards.setSkin(card.id, skin);
    const exported = JSON.parse(JSON.stringify(cards.export(card.id)));
    assert.equal(exported.schema, EXPORT_SCHEMA); assert.equal(exported.card.id, undefined); assert.equal(exported.card.memoryAgentId, undefined);
    const imported = cards.import({ json: JSON.stringify(exported) });
    assert.notEqual(imported.id, card.id); assert.notEqual(imported.memoryAgentId, card.memoryAgentId);
    assert.equal(imported.personality, 'P'); assert.equal(cards.memory(imported.id).entries[0].text, '喜欢蓝色');
    assert.deepEqual(cards.readSkin(imported.id), skin);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('portable copies keep memories without exporting account or session references; mismatched local IDs fail closed', async t => {
  const dir = await tmp();
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cards = new CharacterCards(dir), original = cards.create({ name: '旅人' }, { memoryAgentId: 'account-owner' });
  cards.remember(original.id, { kind: 'event', text: '看见流星', source: { kind: 'agent', reference: 'session-private' } });
  const duplicate = cards.duplicate(original.id);
  const exported = cards.export(duplicate.id);
  assert.equal(exported.memory[0].text, '看见流星');
  assert.deepEqual(exported.memory[0].source, { kind: 'agent' });
  assert.ok(!JSON.stringify(exported).includes(original.id));
  assert.doesNotMatch(JSON.stringify(exported), /account-owner|session-private/);
  assert.equal(cards.memory(original.id).entries[0].source.reference, 'session-private');
  await writeFile(join(cards.dir(duplicate.id), 'card.json'), JSON.stringify(original));
  assert.equal(cards.read(duplicate.id), null);
  assert.throws(() => cards.update(duplicate.id, { name: '错误' }), /INVALID_CHARACTER/);
  assert.equal(cards.read(original.id).name, '旅人');
});

test('SillyTavern V2 JSON and PNG cards map to persona and lore memory without granting authority', async () => {
  const st = { spec: 'chara_card_v2', spec_version: '2.0', data: { name: 'Seraphina', description: '{{char}} is a forest guardian who protects {{user}}.',
    personality: 'gentle, wise', scenario: 'A glade deep in the woods.', first_mes: 'Hello {{user}}!', mes_example: '<START>{{char}}: Welcome.',
    character_book: { entries: [{ keys: ['grove'], content: 'The grove is sacred to {{char}}.', enabled: true }, { content: 'disabled', enabled: false }] } } };
  const parsed = parseExternalCard({ json: JSON.stringify(st) });
  assert.equal(parsed.card.name, 'Seraphina');
  assert.match(parsed.card.personality, /Seraphina is a forest guardian who protects 主人/);
  assert.match(parsed.card.personality, /性格：gentle, wise/); assert.match(parsed.card.personality, /说话示例/);
  assert.equal(parsed.card.backstory, 'A glade deep in the woods.');
  assert.deepEqual(parsed.memory.map(m => m.text), ['The grove is sacred to Seraphina.']);

  const portrait = png(400, 600, { chara: Buffer.from(JSON.stringify(st)).toString('base64') });
  assert.ok(pngTextChunks(portrait).chara);
  const fromPng = parseExternalCard({ pngBase64: portrait.toString('base64') });
  assert.equal(fromPng.card.name, 'Seraphina'); assert.equal(fromPng.skin, null);

  const v1 = parseExternalCard({ json: JSON.stringify({ name: 'Old', description: 'legacy', personality: 'calm' }) });
  assert.equal(v1.source, 'sillytavern-v1'); assert.match(v1.card.personality, /legacy/);

  for (const bad of [{ json: '[]' }, { json: '{"name":"x"}' }, { json: 'not json' }, { pngBase64: png(4, 4, {}).toString('base64') }, { pngBase64: 'AAAA' }])
    assert.throws(() => parseExternalCard(bad), /INVALID_CHARACTER_FILE/);

  const dir = await tmp();
  try {
    const cards = new CharacterCards(dir), card = cards.import({ pngBase64: portrait.toString('base64') });
    assert.equal(cards.memory(card.id).entries[0].kind, 'lore');
    const raw = JSON.parse(await readFile(join(dir, 'characters', card.id, 'card.json'), 'utf8'));
    assert.equal(raw.source, 'sillytavern-chara_card_v2');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
