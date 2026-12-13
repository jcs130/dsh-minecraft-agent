import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  assertCoreIncludesViewer, MANAGED_CORE_SOURCE_SHA256, MANAGED_CORE_VERSION, REQUIRED_CLIENT_CONSOLE_FILES,
} from '../src/managed-core.mjs';

const run = promisify(execFile);
const included = { viewer: { included: true, commit: 'fa702804', assetPack: 'java-1.21.1' } };
const consolePath = 'dist/runtime/dist/client-console';
const viewerPath = 'dist/runtime/dist/viewer';

async function put(root, path, content) {
  const target = join(root, path);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, content);
}

async function putViewer(root) {
  await put(root, 'dist/build.json', JSON.stringify(included));
  for (const name of REQUIRED_CLIENT_CONSOLE_FILES) await put(root, `${consolePath}/${name}`, `/* ${name} */`);
  const hash = name => createHash('sha256').update('test-' + name).digest('hex');
  for (const version of ['1.21.1', '1.21.11']) {
    const view = viewerPath + (version === '1.21.1' ? '' : '/versions/' + version);
    for (const name of ['viewer-client.json', 'public/asset-source.json']) {
      await put(root, view + '/' + name, JSON.stringify({ minecraftVersion: version,
        browserBundleSha256: hash('dist/modern-viewer.js'), mesherSha256: hash('public/mesher.js') }));
  }
  for (const name of [
    'dist/modern-viewer.js', 'public/mesher.js', 'public/mesherWasm.js', 'public/threeWorker.js',
    'public/blocksStates/1.21.1.json', 'public/textures/1.21.1.png',
    'render-assets/blockStatesModels.json', 'render-assets/blocksAtlases.json', 'render-assets/itemsAtlases.json',
  ]) await put(root, view + '/' + name.replace('1.21.1', version), 'test-' + name);
  }
}

test('assertCoreIncludesViewer rejects engine-only or incomplete cores and accepts viewer builds', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-viewer-gate-'));
  try {
    await assert.rejects(() => assertCoreIncludesViewer(root, 'empty-core'), /CORE_VIEWER_MISSING/);

    await put(root, 'dist/build.json', JSON.stringify({ viewer: { included: false, reason: 'explicitly disabled' } }));
    await assert.rejects(() => assertCoreIncludesViewer(root, 'engine-only'), /CORE_VIEWER_MISSING.*explicitly disabled/);

    await put(root, 'dist/build.json', JSON.stringify(included));
    for (const name of REQUIRED_CLIENT_CONSOLE_FILES.slice(0, -1)) {
      await put(root, `${consolePath}/${name}`, `/* ${name} */`);
    }
    await assert.rejects(() => assertCoreIncludesViewer(root, 'missing-console-file'), /CORE_VIEWER_MISSING.*metrics\.js/);
    const metricsScript = `${consolePath}/metrics.js`;
    await mkdir(join(root, metricsScript));
    await assert.rejects(() => assertCoreIncludesViewer(root, 'console-directory'), /CORE_VIEWER_MISSING.*metrics\.js/);
    await rmdir(join(root, metricsScript));
    await put(root, metricsScript, '');
    await assert.rejects(() => assertCoreIncludesViewer(root, 'empty-console-file'), /CORE_VIEWER_MISSING.*metrics\.js/);

    await put(root, metricsScript, '/* metrics.js */');
    await put(root, `${viewerPath}/index.html`, '<html></html>');
    await assert.rejects(() => assertCoreIncludesViewer(root, 'unrelated-viewer-file'), /CORE_VIEWER_MISSING.*viewer-client\.json/);

    await putViewer(root);
    await put(root, `${viewerPath}/public/asset-source.json`, JSON.stringify({ minecraftVersion: '1.21.11' }));
    await assert.rejects(() => assertCoreIncludesViewer(root, 'mismatched-materials'), /CORE_VIEWER_MISSING.*versions must match/);
    await putViewer(root);
    await unlink(join(root, viewerPath, 'public/textures/1.21.1.png'));
    await assert.rejects(() => assertCoreIncludesViewer(root, 'missing-texture-atlas'), /CORE_VIEWER_MISSING.*public\/textures\/1\.21\.1\.png/);
    await putViewer(root);
    await put(root, viewerPath + '/versions/1.21.11/public/mesher.js', 'tampered');
    await assert.rejects(() => assertCoreIncludesViewer(root), /CORE_VIEWER_DIGEST/);
    await putViewer(root);
    const verified = await assertCoreIncludesViewer(root, 'valid-viewer-core');
    assert.deepEqual(verified, {
      viewerIncluded: true,
      viewerCommit: 'fa702804',
      assetPack: 'java-1.21.1',
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('verify-installed-core preserves ordinary installs and rejects half-present or tampered managed releases', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'dsh-installed-viewer-gate-'));
  try {
    const checker = fileURLToPath(new URL('../scripts/verify-installed-core.mjs', import.meta.url));
    const verify = (...flags) => run(process.execPath, [checker, profile, ...flags], { windowsHide: true });
    const plugin = join(profile, 'node_modules/@jcs130/dsh-minecraft-agent');
    const defaultCore = join(plugin, 'node_modules/agent-mc-world');
    const bundledCore = join(plugin, 'assets/managed-core/package');
    const manifest = {
      schema: 1, version: MANAGED_CORE_VERSION, sourceSHA256: MANAGED_CORE_SOURCE_SHA256,
      layout: 'prepared', viewerIncluded: true,
    };
    const metadata = JSON.stringify({
      name: 'agent-mc-world', version: MANAGED_CORE_VERSION, exports: { './package.json':'./package.json' }, dependencies: { zod: '4.6.6' },
    });
    await put(plugin, 'package.json', JSON.stringify({ dependencies: { 'agent-mc-world': MANAGED_CORE_VERSION } }));
    await put(defaultCore, 'package.json', metadata);
    await putViewer(defaultCore);

    assert.equal(JSON.parse((await verify()).stdout).managedCoreVersion, null);
    await assert.rejects(verify('--require-managed-core'), /Managed core manifest is missing/);
    await put(bundledCore, 'package.json', metadata);
    await assert.rejects(verify(), /Managed core manifest is missing/);

    const saveManifest = value => put(plugin, 'assets/managed-core/manifest.json', JSON.stringify(value));
    await saveManifest({ ...manifest, viewerIncluded: false });
    await assert.rejects(verify(), /Invalid managed core manifest/);
    await saveManifest({ ...manifest, sourceSHA256: '0'.repeat(64) });
    await assert.rejects(verify('--require-managed-core'), /Managed core source hash differs from the release pin/);
    await saveManifest(manifest);
    await assert.rejects(verify(), /CORE_VIEWER_MISSING.*assets\/managed-core\/package/);

    await putViewer(bundledCore);
    const saveZod = version => put(plugin, 'node_modules/zod/package.json', JSON.stringify({
      version, exports: { '.': { import: './index.js' }, './package.json': './package.json' },
    }));
    await saveZod('4.6.7');
    await assert.rejects(verify('--require-managed-core'), /Installed Zod differs from its core pin/);
    await saveZod('4.6.6');
    await assert.rejects(verify('--require-managed-core'), /Installed Zod ESM entry is missing/);
    await put(plugin, 'node_modules/zod/index.js', 'export {};');
    await put(plugin, 'node_modules/vec3/index.js', '');
    await put(plugin, 'node_modules/vec3/package.json', JSON.stringify({ version:'0.2.0' }));
    const verified = JSON.parse((await verify('--require-managed-core')).stdout);
    assert.equal(verified.managedCoreVersion, MANAGED_CORE_VERSION);
    assert.equal(verified.viewerIncluded, true);
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
});
