import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extract } from 'tar';
import { hashManagedCoreArchive, MANAGED_CORE_SOURCE_SHA256, MANAGED_CORE_VERSION } from '../src/managed-core.mjs';

const [coreArg, outputArg] = process.argv.slice(2);
const npmCli = process.env.npm_execpath;
if (!coreArg || !outputArg || process.argv.length !== 4 || !npmCli) {
  throw Error('Usage: npm run pack:managed -- <accepted agent-mc-world.tgz> <output directory>');
}
const coreArchive = resolve(coreArg);
const output = resolve(outputArg);
const repository = fileURLToPath(new URL('../', import.meta.url));
const manifestVersion = 1;
if (await hashManagedCoreArchive(coreArchive) !== MANAGED_CORE_SOURCE_SHA256) {
  throw Error('Core archive does not match the pinned managed-core release SHA-256.');
}

const npm = (directory, ...args) => execFileSync(process.execPath, [npmCli, ...args],
  { cwd: directory, encoding: 'utf8', maxBuffer: 12 * 1024 * 1024 });
const pack = (directory, destination) => {
  const [result] = JSON.parse(npm(directory, 'pack', '--ignore-scripts', '--json', '--pack-destination', destination));
  return join(destination, result.filename);
};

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
  const pluginManifest = join(plugin, 'package.json');
  const metadata = JSON.parse(await readFile(pluginManifest, 'utf8'));
  for (const [name, version] of Object.entries(core.dependencies)) {
    if (metadata.dependencies[name] !== undefined && metadata.dependencies[name] !== version) {
      throw Error(`Managed dependency ${name} conflicts with the plugin's pinned version.`);
    }
    metadata.dependencies[name] = version;
  }
  await writeFile(pluginManifest, JSON.stringify(metadata, null, 2) + '\n');
  await writeFile(join(assets, 'manifest.json'), JSON.stringify({
    schema: manifestVersion,
    version: MANAGED_CORE_VERSION,
    sourceSHA256: MANAGED_CORE_SOURCE_SHA256,
    layout: 'prepared',
  }, null, 2) + '\n');
  const result = pack(plugin, output);
  console.log(JSON.stringify({ coreVersion: MANAGED_CORE_VERSION, package: result, sha256: await hashManagedCoreArchive(result) }));
} finally {
  await rm(staging, { recursive: true, force: true });
}
