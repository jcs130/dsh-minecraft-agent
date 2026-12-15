// Node 24. Test a local release archive without changing this checkout or its dependency pin.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { CORE_URL, MANAGED_CORE_VERSION, MANAGED_CORE_SOURCE_SHA256, assertCoreIncludesViewer, hashManagedCoreArchive } from '../src/managed-core.mjs';

const { values: args } = parseArgs({ options: {
  tgz: { type: 'string' }, sha256: { type: 'string' }, version: { type: 'string' },
  keep: { type: 'boolean' }, 'strict-world': { type: 'boolean' }, 'require-viewer': { type: 'boolean' },
} });
assert.ok(args.tgz && /^[a-f\d]{64}$/i.test(args.sha256 ?? ''),
  'Usage: node scripts/test-packed-sdk.mjs --tgz <archive> --sha256 <digest> [--version <sdk>] [--strict-world] [--require-viewer] [--keep]');
const source = fileURLToPath(new URL('../', import.meta.url));
const cwd = mkdtempSync(join(tmpdir(), 'dsh-sdk-'));
const file = name => join(cwd, name);
const json = name => JSON.parse(readFileSync(file(name), 'utf8'));
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(path|systemroot|comspec|pathext|windir)$/i.test(k))),
  HOME: cwd, USERPROFILE: cwd, TMP: cwd, TEMP: cwd, TMPDIR: cwd, npm_config_cache: file('npm-cache'),
  npm_config_userconfig: file('user.npmrc'), npm_config_globalconfig: file('global.npmrc'),
};
function run(command, argv, capture = false) {
  const result = spawnSync(command, argv, { cwd, env, windowsHide: true, encoding: 'utf8',
    stdio: ['ignore', capture ? 'pipe' : 'inherit', 'inherit'] });
  if (result.error) throw result.error;
  if (capture) process.stdout.write(result.stdout);
  assert.equal(result.status, 0, command + ' failed');
  return result.stdout;
}

if (args.keep) console.log('Keeping isolated test directory', cwd);
try {
  const archive = file('candidate.tgz'), url = 'file:candidate.tgz';
  copyFileSync(args.tgz, archive);
  const parityTests = ['sdk-activity', 'sdk-session', 'continuation-gate', 'qiandengji-party',
    'companion-surface', 'context-updates', 'notice-boundary', 'autonomy-wake',
    'sdk-journal', 'inventory-projection'].map(name => `test/${name}.test.mjs`);
  const sha256 = await hashManagedCoreArchive(archive);
  assert.equal(sha256, args.sha256.toLowerCase(), 'SDK archive SHA-256 mismatch');
  for (const path of ['package.json', 'package-lock.json', 'src', 'test/body-convergence.test.mjs', ...parityTests, 'test/fixtures']) {
    cpSync(join(source, path), file(path), { recursive: true,
      filter: src => basename(src) !== 'node_modules' && !lstatSync(src).isSymbolicLink() });
  }
  const pkg = json('package.json');
  const pin = () => json('package-lock.json').packages['node_modules/agent-mc-world'];
  assert.equal(pkg.dependencies['agent-mc-world'], CORE_URL);
  assert.equal(pin().version, MANAGED_CORE_VERSION);
  assert.equal(pin().resolved, CORE_URL);
  pkg.dependencies['agent-mc-world'] = url;
  writeFileSync(file('package.json'), JSON.stringify(pkg, null, 2));
  console.log('Installing isolated SDK', { sha256, ordinaryVersion: MANAGED_CORE_VERSION });
  // Only fixed arguments enter cmd.exe. User paths never enter a shell command.
  const install = ['install', '--ignore-scripts', '--include=dev', '--no-audit', '--no-fund'];
  if (process.platform === 'win32') run('cmd.exe', ['/d', '/c', 'npm.cmd', ...install]);
  else run('npm', install);
  const installed = json('node_modules/agent-mc-world/package.json');
  const locked = pin();
  assert.equal(installed.name, 'agent-mc-world');
  if (args.version !== undefined) assert.equal(installed.version, args.version, 'Unexpected SDK version');
  assert.equal(locked.version, installed.version);
  assert.equal(locked.resolved, url);
  assert.equal(locked.integrity, 'sha512-' + createHash('sha512').update(readFileSync(archive)).digest('base64'));
  const managed = file('src/managed-core.mjs');
  writeFileSync(managed, readFileSync(managed, 'utf8').replace(CORE_URL, url)
    .replace(MANAGED_CORE_VERSION, installed.version).replace(MANAGED_CORE_SOURCE_SHA256, sha256));
  const build = 'node_modules/agent-mc-world/dist/build.json';
  const viewerIncluded = existsSync(file(build)) && json(build).viewer?.included === true;
  console.log('Checking installed public SDK entries', { candidateVersion: installed.version, viewerIncluded });
  if (args['require-viewer']) await assertCoreIncludesViewer(file('node_modules/agent-mc-world'));
  run(process.execPath, ['--input-type=module', '--eval', `
    import assert from 'node:assert/strict';
    import metadata from 'agent-mc-world/package.json' with { type: 'json' };
    import * as sdk from 'agent-mc-world/client';
    import { createMinecraftMcpServer } from 'agent-mc-world/mcp';
    import { createDecisionPort } from 'agent-mc-world/decisions';
    import { RecoveryLoop } from 'agent-mc-world/learning';
    import { MANAGED_CORE_VERSION, MANAGED_CORE_SOURCE_SHA256, CORE_URL } from './src/managed-core.mjs';
    assert.equal(metadata.version, MANAGED_CORE_VERSION);
    assert.equal(MANAGED_CORE_SOURCE_SHA256, process.argv[1]);
    assert.equal(CORE_URL, 'file:candidate.tgz');
    assert.equal(sdk.BODY_PROTOCOL, 'agent-mc-body/v1');
    for (const name of ['MinecraftAgentClient','createBodyAdapterWorld','createMinecraftTaskVerifier',
      'validateMinecraftDoneChecks','ActivityPlanner','AutonomyRecoveryPolicy','IdleReadinessWakePolicy'])
      assert.equal(typeof sdk[name], 'function', 'Missing SDK export ' + name);
    for (const fn of [createMinecraftMcpServer, createDecisionPort, RecoveryLoop]) assert.equal(typeof fn, 'function');
  `, sha256]);
  const tap = run(process.execPath, ['--test', '--test-reporter=tap', 'test/body-convergence.test.mjs'], true);
  assert.match(tap, /^# skipped 0\s*$/m, 'Skipped body tests do not qualify as SDK verification');
  assert.ok(Number(tap.match(/^# pass (\d+)/m)?.[1]) >= 10, 'Incomplete body verification suite');
  if (installed.exports?.['./autonomy']) {
    const parity = run(process.execPath, ['--test', '--test-reporter=tap',
      ...parityTests], true);
    console.log('Packed SDK host tests', parity.match(/^# (?:pass|fail|skipped) \d+/gm));
    const exported = run(process.execPath, ['--input-type=module', '-e',
      "import {loadCoreAutonomy} from './src/managed-core.mjs';const s=await loadCoreAutonomy();console.log(JSON.stringify({session:!!s?.AutonomySession,refusal:!!s?.IdleReadinessWakePolicy?.prototype.noteRefusal}));"], true);
    const { session, refusal } = JSON.parse(exported);
    if (session && refusal) assert.match(parity, /^# skipped 0\s*$/m, 'A declared autonomy capability was skipped');
  }
  if (args['strict-world']) run(process.execPath, ['test/fixtures/body-world-evidence.mjs', '--strict']);
  console.log('Packed SDK verification passed', { sha256, ordinaryVersion: MANAGED_CORE_VERSION,
    candidateVersion: installed.version, viewerIncluded, strictWorld: !!args['strict-world'] });
} finally {
  if (!args.keep) rmSync(cwd, { recursive: true, force: true, maxRetries: 5 });
}
