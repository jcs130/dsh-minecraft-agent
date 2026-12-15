import {readFile, lstat, open, rename, unlink} from 'node:fs/promises';
import {isAbsolute, resolve} from 'node:path';
import {randomUUID} from 'node:crypto';

/** Never reinterpret a name from an unknown server pack. World #218's
 * party.status reads the authenticated roster, not the guild invitation. */
export function partySelectors(definitions) {
  if (!Array.isArray(definitions)) return;
  const existing = definitions.filter(d => d?.id?.startsWith('party.'));
  if (!existing.length) return {invitation:'party.invitation',roster:'party.roster'};
  if (existing.length !== 1 || existing[0].id !== 'party.status') return;
  try {
    if (typeof existing[0].matchReply !== 'function' ||
      existing[0].command([]) !== '/mycli social party status --json') return;
    return {invitation:'party.invitation',roster:'party.status'};
  } catch { return; }
}

/** The explicit server pack owns its existing selectors and safety policy. */
export function needsPartyAdapter(config, definitions, injected = false) {
  return config.serverPack === 'qiandengji' && config.autonomy?.mode === 'continuous' &&
    config.autonomy?.partyAssist !== false && typeof config.goal === 'string' && !!config.goal.trim() &&
    !injected && !config.managedGoals && config.minecraft?.provider !== 'java-client' &&
    Array.isArray(definitions) && definitions.some(d => d?.id === 'trial.status') &&
    !!partySelectors(definitions);
}

/** A single read on entering an existing continuous game. Only the installed
 * pack understands the journal, updates RPG facts and correlates its response.
 * No timer, chat commands, goal mutation or implicit acceptance. */
export function createJournalResume({config, definitions, tools, injected, read, inspect, eligible, current}) {
  if (config.serverPack !== 'qiandengji' || config.managedGoals || injected ||
      config.autonomy?.mode !== 'continuous' || config.autonomy.readJournalOnResume === false ||
      typeof config.goal !== 'string' || !config.goal.trim() || config.minecraft?.enabled === false || !tools?.some(t => t.name === 'mymc_query') ||
      !Array.isArray(definitions)) return;
  try {
    const def = definitions.find(d => d?.id === 'journal');
    if (typeof def?.matchReply !== 'function' || !def.command(['mine'])) return;
  } catch { return; } // An older pack may not accept the personal filter.
  const checked = new Set();
  const remember = key => {
    checked.add(key);
    while (checked.size > 32) checked.delete(checked.values().next().value);
  };
  let progress;
  const stats = { reads:0, replies:0, unresolved:0 };
  let last;
  const defer = reason => { last = reason; };
  return {
    stats,
    snapshot() { return {...stats, ...(last ? {last} : {})}; },
    seen(frame, name, value) {
      const d = value?.data;
      if (!frame?.ready || !['mymc_query','mymc_query_receipt'].includes(name) || d?.query !== 'journal'
          || d.arguments?.[0] !== 'mine' || !['replied','sent'].includes(d.phase)) return;
      const key = journalScope(frame);
      if (key) { remember(key); last = 'model-read'; }
    },
    async prepare(frame, signal) {
      const key = journalScope(frame);
      if (progress || signal?.aborted || (key && checked.has(key))) return;
      if (!key) return defer('awaiting-fresh-identity');
      if (!eligible(frame)) return defer('host-busy');
      last = 'checking';
      remember(key);
      progress = true;
      stats.reads++;
      try {
        const input = { query: 'journal', arguments: ['mine'] };
        const limit = AbortSignal.timeout(2500);
        const guard = signal ? AbortSignal.any([signal, limit]) : limit;
        const result = await read(input, guard);
        if (guard.aborted || key !== journalScope(current())) {
          last = 'late-receipt';
          stats.unresolved++;
          return;
        }
        const d = result?.data;
        if (d?.query === 'journal' && d.arguments?.length === 1 && d.arguments[0] === 'mine'
            && d.phase === 'replied' && d.reply?.ok === true && d.outcomeUnknown === false && !result.failed) {
          stats.replies++;
          last = 'verified';
        } else { stats.unresolved++; last = 'unconfirmed'; }
        try { inspect?.('mymc_query', input, result); } catch { /* observer is optional */ }
      } catch {
        // No replay after a timeout or disconnect. The published SDK keeps the
        // original receipt; the model can inspect its own journal explicitly.
        stats.unresolved++;
        last = 'unconfirmed';
      } finally { progress = false; }
    },
  };
}
export function journalScope(frame) {
  const {facts:f,execution:e,goal:g,nowMs=Date.now()} = frame ?? {};
  const d = f?.decisionStability;
  if (!frame?.ready || !g?.id || g.activation !== 'armed' || g.phase !== 'active' ||
      !e?.run || e.phase !== 'started' || !Number.isSafeInteger(e.generation) ||
      !f?.world?.key || !Array.isArray(d?.identity) || !d.identity[0] || !d.identity[1] ||
      !Number.isSafeInteger(d.route?.generation) || !Number.isSafeInteger(d.sampledAtMs) ||
      d.sampledAtMs > nowMs || nowMs-d.sampledAtMs > 3500 || !(d.health > 0)) return;
  return JSON.stringify([e.run,e.generation,d.identity,d.route.generation,f.world.key,g.id]);
}

/** Optional server-pack access; no identity, password or HTTP protocol is implemented here. */
export async function qiandengjiAccess(config) {
  if (!config.qiandengjiAccess) return null;
  if (config.serverPack !== 'qiandengji') throw Error('QIANDENGJI_SERVER_PACK_REQUIRED');
  const directory = config.qiandengjiAccess.directory;
  if (typeof directory !== 'string' || !isAbsolute(directory)) throw Error('PRIVATE_ACCESS_DIRECTORY_REQUIRED');
  let portal;
  try { portal = await import('agent-mc-qiandengji/portal'); }
  catch { throw Error('QIANDENGJI_PORTAL_PACKAGE_REQUIRED'); }
  return new portal.QiandengjiPortalAccess({directory:resolve(directory)});
}

export async function readPrivateFile(file, maxBytes = 65536) {
  if (typeof file !== 'string' || !isAbsolute(file)) throw Error('PRIVATE_FILE_ABSOLUTE_PATH_REQUIRED');
  const info = await lstat(file);
  if (!info.isFile() || info.isSymbolicLink() || info.size < 1 || info.size > maxBytes
    || process.platform !== 'win32' && (info.mode & 0o077)) throw Error('PRIVATE_FILE_REQUIRED');
  return readFile(file, 'utf8');
}

/** The caller must use these exact settings, including the private login config. */
export async function verifyQiandengjiConnection(access, minecraft) {
  if (!access) return;
  const settings = await access.connectionSettings();
  for (const key of ['host','port','version','username','auth','loginConfigFile']) {
    if (minecraft?.[key] !== settings[key]) throw Error('QIANDENGJI_IDENTITY_BINDING_MISMATCH');
  }
}

/** Whitelist server metadata; the API's ready state never claims a live game connection. */
export function publicAccessState(value, gameReady = false) {
  if (!value) return null;
  const states = ['missing','identity_saved','ready','not_created','pending','unknown','awaiting_game_bridge'];
  return {username:/^ag_[A-Za-z0-9_]{1,13}$/.test(value.username ?? '') ? value.username : null,
    state:states.includes(value.state) ? value.state : 'unknown',
    identitySaved:value.identitySaved === true, gameAccountCreated:value.gameAccountCreated === true,
    checkedAt:typeof value.checkedAt === 'string' && /^\d{4}-\d\d-\d\dT[\d:.+-]+Z?$/.test(value.checkedAt)
      && Number.isFinite(Date.parse(value.checkedAt)) ? value.checkedAt : null,
    gameReady:gameReady === true};
}

/** Explicit local setup only. Binding stages the next load; it never reloads a host or enables play. */
export async function runJoin(argv, output = line => console.log(line)) {
  const [action, ...rest] = argv;
  if (action === '--help' || action === 'help') {
    output('Usage: dsh-minecraft-join prepare|status|import|bind --config-file <absolute private agent.json> [--invite-url-file <private file> --username ag_Name] [--identity-file <existing private identity.json>]\nNo game, model, host restart or automatic connection. Credentials stay in the server pack\'s private identity file.');
    return;
  }
  if (!['prepare','status','import','bind'].includes(action) || rest.length % 2) throw Error('INVALID_JOIN_ARGUMENTS');
  const args = {};
  const allowed = new Set(['--config-file', ...(action === 'prepare' ? ['--invite-url-file','--username'] : []),
    ...(action === 'import' ? ['--identity-file'] : [])]);
  for (let i = 0; i < rest.length; i += 2) {
    if (!allowed.has(rest[i]) || Object.hasOwn(args,rest[i]) || !rest[i+1] || rest[i+1].startsWith('--')) throw Error('INVALID_JOIN_ARGUMENTS');
    args[rest[i]] = rest[i+1];
  }
  const file = args['--config-file'], original = await readPrivateFile(file);
  const config = JSON.parse(original), access = await qiandengjiAccess(config);
  if (!access) throw Error('QIANDENGJI_ACCESS_CONFIG_REQUIRED');
  // Serialize separate CLI processes before touching the shared official identity.
  // A stale lock is retained for operator inspection after a crash, never stolen.
  const lock = await open(file + '.join.lock', 'wx', 0o600);
  try {
    await lock.writeFile(JSON.stringify({pid:process.pid,startedAt:new Date().toISOString()}) + '\n');
    let state, backup = null;
    if (action === 'prepare') {
      const saved = await access.state();
      const inviteUrl = !saved.identitySaved && args['--invite-url-file']
        ? (await readPrivateFile(args['--invite-url-file'],8192)).trim() : undefined;
      state = await access.prepare({inviteUrl, username:args['--username']});
    } else if (action === 'import') state = await access.importIdentity(args['--identity-file']);
    else if (action === 'status') state = await access.status();
    else {
      const settings = await access.connectionSettings();
      const stateNow = await access.state();
      // A body directory with prior history belongs to that exact role and realm.
      if (config.minecraft?.username && ['username','host','port'].some(key => config.minecraft[key] !== settings[key]))
        throw Error('EXISTING_BODY_IDENTITY_CONFLICT');
      if (await readFile(file,'utf8') !== original) throw Error('CONFIG_CHANGED_DURING_BIND');
      backup = file + '.before-join-' + randomUUID() + '.json';
      const backupHandle = await open(backup,'wx',0o600);
      try { await backupHandle.writeFile(original); } finally { await backupHandle.close(); }
      const temp = file + '.' + randomUUID() + '.tmp';
      try {
        const handle = await open(temp,'wx',0o600);
        try { await handle.writeFile(JSON.stringify({...config, startPaused:true,
          qiandengjiAccess:{...config.qiandengjiAccess,bindingId:randomUUID()},
          minecraft:{...config.minecraft,...settings}},null,2) + '\n'); } finally { await handle.close(); }
        await rename(temp,file);
      } finally { await unlink(temp).catch(()=>{}); }
      state = stateNow;
    }
    output(JSON.stringify({...publicAccessState(state), action, stagedForNextLoad:action === 'bind',
      ...(backup ? {backupFile:backup} : {}), gameConnections:0, modelRequests:0}));
  } finally { await lock.close(); await unlink(file + '.join.lock'); }
}

