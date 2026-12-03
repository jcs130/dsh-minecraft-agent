import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { lstat, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { prepareDshNativeStreams } from './dsh-native-streams.mjs';

export const MANAGED_CORE_VERSION = '0.5.7-rc.160-preview.222';
export const MANAGED_CORE_SOURCE_SHA256 = '8f3a761cb0f05495ec5b2e95c08b40c0d2a554c79a19bf2f19b9e2abe4c8ed30';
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
  for (const name of REQUIRED_VIEWER_FILES) {
    await requireAsset(`viewer/${name}`);
  }
  const viewerDir = join(coreDir, 'dist/runtime/dist/viewer');
  let version;
  let materialVersion;
  try {
    const client = JSON.parse(await readFile(join(viewerDir, 'viewer-client.json'), 'utf8'));
    const materials = JSON.parse(await readFile(join(viewerDir, 'public/asset-source.json'), 'utf8'));
    version = client?.minecraftVersion;
    materialVersion = materials?.minecraftVersion;
  } catch {
    throw Error(`CORE_VIEWER_MISSING (${label}): invalid viewer-client.json or public/asset-source.json.`);
  }
  if (typeof version !== 'string' || !/^\d+(?:\.\d+)+$/.test(version) || version !== materialVersion) {
    throw Error(`CORE_VIEWER_MISSING (${label}): viewer and material versions must match.`);
  }
  await requireAsset(`viewer/public/blocksStates/${version}.json`);
  await requireAsset(`viewer/public/textures/${version}.png`);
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
      || manifest.layout !== 'prepared') {
    throw Error('托管核心归档的清单无效。请重新安装插件归档。');
  }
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
    for (const name of ['minecraft-data', 'mineflayer']) {
      if (requireCore(name + '/package.json').version !== metadata.dependencies[name]) {
        throw Error('托管核心依赖与插件清单不一致。请重新安装插件归档。');
      }
    }
    prepareDshNativeStreams(requireCore);
    const [client, mcp] = await Promise.all([
      import(pathToFileURL(join(embeddedCore, 'dist/runtime/src/client/index.js')).href),
      import(pathToFileURL(join(embeddedCore, 'dist/runtime/src/mcp/server.js')).href),
    ]);
    if (!client.MINECRAFT_TASK_AGENT_TOOL?.parameters?.properties?.action?.enum?.includes('wait')
      || typeof client.MinecraftAgentClient !== 'function' || typeof mcp.createMinecraftMcpServer !== 'function') {
      throw Error('托管核心版本缺少任务和等待能力。请重新安装插件归档。');
    }
    return { client, mcp, version: MANAGED_CORE_VERSION };
  });
  loading.catch(() => { loading = undefined; });
  return loading;
}
