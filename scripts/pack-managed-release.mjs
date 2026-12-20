import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extract } from 'tar';
import { assertReleaseTree } from './sync-core.mjs';
import { CORE_URL, SERVER_PACK_URL, SERVER_PACK_VERSION, SERVER_PACK_SOURCE_SHA256, assertCoreIncludesViewer, hashManagedCoreArchive, MANAGED_CORE_SOURCE_SHA256, MANAGED_CORE_VERSION } from '../src/managed-core.mjs';

const [coreArg, outputArg, defaultCoreArg] = process.argv.slice(2);
const npmCli = process.env.npm_execpath;
if (!coreArg || !outputArg || (process.argv.length !== 4 && process.argv.length !== 5) || !npmCli) {
  throw Error('Usage: npm run pack:managed -- <accepted agent-mc-world.tgz> <output directory> [default agent-mc-world.tgz]');
}
const coreArchive = resolve(coreArg);
const defaultCoreArchive = defaultCoreArg ? resolve(defaultCoreArg) : coreArchive;
const output = resolve(outputArg);
const repository = fileURLToPath(new URL('../', import.meta.url));
assertReleaseTree(JSON.parse(await readFile(join(repository, 'package.json'), 'utf8')));
const manifestVersion = 1;
if (await hashManagedCoreArchive(coreArchive) !== MANAGED_CORE_SOURCE_SHA256) {
  throw Error('Core archive does not match the pinned managed-core release SHA-256.');
}

const lock = JSON.parse(await readFile(join(repository, 'package-lock.json'), 'utf8')).packages;
async function checkIntegrity(name, archive, entry) {
  const hash = createHash('sha512');
  for await (const chunk of createReadStream(archive)) hash.update(chunk);
  if ('sha512-' + hash.digest('base64') !== entry.integrity) throw Error(name + ' archive failed lockfile integrity.');
}
const pinned = lock['node_modules/agent-mc-world'];
if (pinned?.version !== MANAGED_CORE_VERSION || pinned.resolved !== CORE_URL)
  throw Error('Core lock does not match release URL and version.');
for (const archive of new Set([coreArchive, defaultCoreArchive])) {
  if (archive !== coreArchive && await hashManagedCoreArchive(archive) !== MANAGED_CORE_SOURCE_SHA256)
    throw Error('Default core archive failed SHA-256.');
  await checkIntegrity('agent-mc-world', archive, pinned);
}

function mergeCoreDependencies(metadata, dependencies) {
  for (const [name, version] of Object.entries(dependencies)) {
    if (metadata.dependencies[name] !== undefined && metadata.dependencies[name] !== version) {
      throw Error(`Core dependency ${name} conflicts with the plugin's pinned version.`);
    }
    metadata.dependencies[name] = version;
  }
}

const npm = (directory, ...args) => execFileSync(process.execPath, [npmCli, ...args],
  { cwd: directory, encoding: 'utf8', maxBuffer: 12 * 1024 * 1024 });
const pack = (directory, destination, source = '.') => {
  const [result] = JSON.parse(npm(directory, 'pack', source, '--ignore-scripts', '--json', '--pack-destination', destination));
  return join(destination, result.filename);
};

async function bundleLockedDependency(metadata, plugin, staging, name, version, candidates) {
  const entry = candidates.find(candidate => candidate?.version === version);
  if (!entry?.resolved || !entry.integrity?.startsWith('sha512-')) {
    throw Error(`Cannot bundle ${name}: the exact version, archive and integrity must be locked.`);
  }
  const archive = pack(repository, staging, entry.resolved);
  await checkIntegrity(name, archive, entry);
  if (name === 'agent-mc-qiandengji' && await hashManagedCoreArchive(archive) !== SERVER_PACK_SOURCE_SHA256)
    throw Error('Server pack failed SHA-256.');

  const target = join(plugin, 'node_modules', name);
  await mkdir(target, { recursive: true });
  await extract({ file: archive, cwd: target, strip: 1, strict: true });
  const pkg = JSON.parse(await readFile(join(target, 'package.json'), 'utf8'));
  if (pkg.name !== name || pkg.version !== version) throw Error(`Archive has the wrong ${name} package identity.`);
  metadata.bundledDependencies = Array.from(new Set([...metadata.bundledDependencies, name]));
}

const staging = await mkdtemp(join(tmpdir(), 'dsh-managed-release-'));
try {
  const plugin = join(staging, 'plugin');
  await Promise.all([mkdir(plugin), mkdir(output, { recursive: true })]);
  execFileSync(process.execPath, [join(repository, 'scripts/build-harness.mjs')], { cwd: repository, stdio: 'inherit' });
  const pluginPack = pack(repository, staging);
  await extract({ file: pluginPack, cwd: plugin, strip: 1, strict: true });
  const assets = join(plugin, 'assets/managed-core');
  const prepared = join(assets, 'package');
  await mkdir(prepared, { recursive: true });
  await extract({ file: coreArchive, cwd: prepared, strip: 1, strict: true });
  const core = JSON.parse(await readFile(join(prepared, 'package.json'), 'utf8'));
  if (core.name !== 'agent-mc-world' || core.version !== MANAGED_CORE_VERSION) {
    throw Error('Archive has the wrong core package identity.');
  }
  const managedViewer = await assertCoreIncludesViewer(prepared, 'assets/managed-core/package');
  const pluginManifest = join(plugin, 'package.json');
  const metadata = JSON.parse(await readFile(pluginManifest, 'utf8'));
  mergeCoreDependencies(metadata, core.dependencies);
  if (metadata.dependencies['agent-mc-world'] !== CORE_URL ||
      metadata.optionalDependencies?.['agent-mc-qiandengji'] !== SERVER_PACK_URL ||
      lock['node_modules/agent-mc-qiandengji']?.resolved !== SERVER_PACK_URL)
    throw Error('Unexpected release source URL.');
  let defaultCoreVersion;
  let serverPackVersion = null;
  {
    const bundledCore = join(plugin, 'node_modules/agent-mc-world');
    await mkdir(bundledCore, { recursive: true });
    await extract({ file: defaultCoreArchive, cwd: bundledCore, strip: 1, strict: true });
    const defaultCore = JSON.parse(await readFile(join(bundledCore, 'package.json'), 'utf8'));
    if (defaultCore.name !== 'agent-mc-world' || defaultCore.version !== MANAGED_CORE_VERSION) throw Error('Default core archive has the wrong package identity.');
    await assertCoreIncludesViewer(bundledCore, 'node_modules/agent-mc-world');
    mergeCoreDependencies(metadata, defaultCore.dependencies);
    metadata.dependencies['agent-mc-world'] = defaultCore.version;
    metadata.bundledDependencies = Array.from(new Set([...(metadata.bundledDependencies ?? []), 'agent-mc-world']));
    defaultCoreVersion = defaultCore.version;
    // The optional pack must resolve the bundled core beside it. A host may
    // also already have a different Zod, which then cannot satisfy this core.
    serverPackVersion = SERVER_PACK_VERSION;
    metadata.optionalDependencies['agent-mc-qiandengji'] = serverPackVersion;
    await bundleLockedDependency(metadata, plugin, staging, 'agent-mc-qiandengji', serverPackVersion,
      [lock['node_modules/agent-mc-qiandengji']]);
    for (const name of ['zod', 'vec3']) {
      await bundleLockedDependency(metadata, plugin, staging, name, core.dependencies[name],
        [lock['node_modules/agent-mc-world/node_modules/' + name], lock['node_modules/' + name]]);
    }
  }
  await writeFile(pluginManifest, JSON.stringify(metadata, null, 2) + '\n');
  await writeFile(join(assets, 'manifest.json'), JSON.stringify({
    schema: manifestVersion,
    version: MANAGED_CORE_VERSION,
    sourceSHA256: MANAGED_CORE_SOURCE_SHA256,
    layout: 'prepared',
    viewerIncluded: managedViewer.viewerIncluded,
  }, null, 2) + '\n');
  const result = pack(plugin, output);
  console.log(JSON.stringify({ coreVersion: MANAGED_CORE_VERSION, defaultCoreVersion, serverPackVersion,
    viewerIncluded: managedViewer.viewerIncluded, package: result, sha256: await hashManagedCoreArchive(result) }));
} finally {
  await rm(staging, { recursive: true, force: true });
}
