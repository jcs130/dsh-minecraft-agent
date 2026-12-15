import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { lstat, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { prepareDshNativeStreams } from './dsh-native-streams.mjs';

export const MANAGED_CORE_VERSION = '0.5.7-rc.160-preview.357';
export const MANAGED_CORE_SOURCE_SHA256 = '21a4950bdb364f19f8746969c345084201d8efda5c3e8a9fdbea283de7a67302';
export const SERVER_PACK_VERSION = '0.5.0-rc.50-preview.110';
export const SERVER_PACK_SOURCE_SHA256 = '9d66bb46cbe59f8965a0a1b243bfebc0eecbd03e5bcef4f848c41438aaa34482';
export const CORE_URL = 'https://github.com/jcs130/minecraft-ai-friend/releases/download/agent-mc-world-v0.5.7-rc.160-preview.357/agent-mc-world-0.5.7-rc.160-preview.357.tgz';
export const SERVER_PACK_URL = 'https://github.com/jcs130/cortico-world-qiandengji/releases/download/cortico-world-mc-task-agent-v0.1.0-rc.149/agent-mc-qiandengji-0.5.0-rc.50-preview.110.tgz';
export const REQUIRED_CLIENT_CONSOLE_FILES = ['index.html', 'console.css', 'console.js', 'metrics.html', 'metrics.css', 'metrics.js'];
const REQUIRED_VIEWER_FILES = [
  'viewer-client.json', 'dist/modern-viewer.js', 'public/asset-source.json',
  'public/mesher.js', 'public/mesherWasm.js', 'public/threeWorker.js',
  'render-assets/blockStatesModels.json', 'render-assets/blocksAtlases.json', 'render-assets/itemsAtlases.json',
];
const bundleUrl = import.meta.url.endsWith('/lib/plugins/managed-core.mjs')
  ? new URL('../../assets/managed-core/', import.meta.url)
  : new URL('../assets/managed-core/', import.meta.url);
const manifestFile = new URL('manifest.json', bundleUrl);
const embeddedCore = fileURLToPath(new URL('package/', bundleUrl));
let loading;

export function managedMinecraftCoreAvailable() {
  return existsSync(manifestFile) && existsSync(join(embeddedCore, 'package.json'));
}

export async function hashManagedCoreArchive(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

export async function assertCoreIncludesViewer(coreDir, label = 'agent-mc-world') {
  let build;
  try {
    build = JSON.parse(await readFile(join(coreDir, 'dist/build.json'), 'utf8'));
  } catch (error) {
    throw Error(`CORE_VIEWER_MISSING (${label}): missing or unreadable dist/build.json (${error instanceof Error ? error.message : String(error)}).`);
  }
  if (build?.viewer?.included !== true) {
    throw Error(
      `CORE_VIEWER_MISSING (${label}): archive was built without web console/viewer (${build?.viewer?.reason ?? 'viewer.included !== true'}). `
      + 'In agent-mc-world, run node scripts/prepare-viewer.mjs <mc-visual-console-...tgz> and npm run build:release before packing.',
    );
  }
  async function requireAsset(asset) {
    const stats = await lstat(join(coreDir, 'dist/runtime/dist', asset)).catch(error => {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
      return null;
    });
    if (!stats?.isFile() || stats.size === 0) {
      throw Error(`CORE_VIEWER_MISSING (${label}): required non-empty file dist/runtime/dist/${asset}.`);
    }
  }
  for (const name of REQUIRED_CLIENT_CONSOLE_FILES) {
    await requireAsset(`client-console/${name}`);
  }
  for (const version of ['1.21.1', '1.21.11']) {
    const base = version === '1.21.1' ? 'viewer' : 'viewer/versions/' + version;
    for (const name of REQUIRED_VIEWER_FILES) await requireAsset(base + '/' + name);
    const dir = join(coreDir, 'dist/runtime/dist', base);
    const read = async name => JSON.parse(await readFile(join(dir, name), 'utf8'));
    const client = await read('viewer-client.json');
    const materials = await read('public/asset-source.json');
    if (client.minecraftVersion !== version || materials.minecraftVersion !== version)
      throw Error('CORE_VIEWER_MISSING (' + label + '): viewer and material versions must match.');
    await requireAsset(base + '/public/blocksStates/' + version + '.json');
    await requireAsset(base + '/public/textures/' + version + '.png');
    for (const [file, expected] of [['dist/modern-viewer.js', client.browserBundleSha256], ['public/mesher.js', client.mesherSha256]]) {
      if (await hashManagedCoreArchive(join(dir, file)) !== expected)
        throw Error('CORE_VIEWER_DIGEST (' + label + '): ' + base + '/' + file + ' SHA-256 mismatch.');
    }
  }
  return {
    viewerIncluded: true,
    viewerCommit: build.viewer.commit ?? null,
    assetPack: build.viewer.assetPack ?? null,
  };
}

async function readManifest() {
  if (!managedMinecraftCoreAvailable()) throw Error('安装含托管核心的 Minecraft 插件归档后，即可启用托管任务。');
  const manifest = JSON.parse(await readFile(manifestFile, 'utf8'));
  if (manifest.schema !== 1 || manifest.version !== MANAGED_CORE_VERSION
      || manifest.sourceSHA256 !== MANAGED_CORE_SOURCE_SHA256
      || manifest.layout !== 'prepared' || manifest.viewerIncluded !== true) {
    throw Error('托管核心归档的清单无效。请重新安装插件归档。');
  }
}

// Resolve optional SDK entry points from the very same package as /client.
// An absent declaration is legacy support. A broken declared entry is an
// installation error, never a reason to silently switch to a second SDK.
export async function loadCoreAutonomy(requireCore = createRequire(import.meta.url)) {
  const metadata = requireCore('agent-mc-world/package.json');
  if (!Object.hasOwn(metadata.exports ?? {}, './autonomy')) return undefined;
  const api = await import(pathToFileURL(requireCore.resolve('agent-mc-world/autonomy')).href);
  if (api.AutonomySession !== undefined) {
    for (const key of ['observe','advise','admitted','inspected','outcome','routeReview','sample','changeNeeded']) {
      if (typeof api.AutonomySession?.prototype?.[key] !== 'function')
        throw Error('Incompatible agent-mc-world/autonomy: missing AutonomySession.' + key);
    }
  }
  return api;
}

/** Load the pinned, bundled managed core. The ordinary core remains a separate dependency. */
export function loadManagedMinecraftCore() {
  if (loading) return loading;
  loading = readManifest().then(async () => {
    const metadataPath = join(embeddedCore, 'package.json');
    const metadata = JSON.parse(await readFile(metadataPath, 'utf8'));
    if (metadata.name !== 'agent-mc-world' || metadata.version !== MANAGED_CORE_VERSION) {
      throw Error('托管核心版本与插件清单不一致。请重新安装插件归档。');
    }
    const requireCore = createRequire(metadataPath);
    for (const name of ['minecraft-data', 'mineflayer', 'zod', 'vec3']) {
      const manifest = name === 'vec3' ? join(dirname(requireCore.resolve(name)), 'package.json') : name + '/package.json';
      if (requireCore(manifest).version !== metadata.dependencies[name]) {
        throw Error('托管核心依赖与插件清单不一致。请重新安装插件归档。');
      }
    }
    prepareDshNativeStreams(requireCore);
    await assertCoreIncludesViewer(embeddedCore);
    // Resolve the embedded package's own exports, including for ESM-only hosts.
    const [client, mcp, decisions, learning] = await Promise.all(
      ['client', 'mcp', 'decisions', 'learning'].map(key =>
        import(pathToFileURL(requireCore.resolve('agent-mc-world/' + key)).href)));
    if (!client.MINECRAFT_TASK_AGENT_TOOL?.parameters?.properties?.action?.enum?.includes('wait')
      || typeof client.MinecraftAgentClient !== 'function' || typeof mcp.createMinecraftMcpServer !== 'function') {
      throw Error('托管核心版本缺少任务和等待能力。请重新安装插件归档。');
    }
    return { client, mcp, decisions, learning, autonomy: await loadCoreAutonomy(requireCore), version: MANAGED_CORE_VERSION };
  });
  loading.catch(() => { loading = undefined; });
  return loading;
}
