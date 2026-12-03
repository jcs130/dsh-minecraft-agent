import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { assertCoreIncludesViewer, REQUIRED_CLIENT_CONSOLE_FILES } from '../src/managed-core.mjs';

test('assertCoreIncludesViewer rejects engine-only or incomplete cores and accepts viewer builds', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-viewer-gate-'));
  try {
    await assert.rejects(() => assertCoreIncludesViewer(root, 'empty-core'), /CORE_VIEWER_MISSING/);

    await mkdir(join(root, 'dist/runtime/dist/client-console'), { recursive: true });
    await mkdir(join(root, 'dist/runtime/dist/viewer'), { recursive: true });
    await writeFile(join(root, 'dist/build.json'), JSON.stringify({
      viewer: { included: false, reason: 'explicitly disabled' },
    }));
    await assert.rejects(() => assertCoreIncludesViewer(root, 'engine-only'), /CORE_VIEWER_MISSING.*explicitly disabled/);

    await writeFile(join(root, 'dist/build.json'), JSON.stringify({
      viewer: { included: true, commit: 'fa702804', assetPack: 'java-1.21.1' },
    }));
    for (const name of REQUIRED_CLIENT_CONSOLE_FILES.slice(0, -1)) {
      await writeFile(join(root, 'dist/runtime/dist/client-console', name), `/* ${name} */`);
    }
    await assert.rejects(() => assertCoreIncludesViewer(root, 'missing-console-file'), /CORE_VIEWER_MISSING.*metrics\.js/);

    await writeFile(join(root, 'dist/runtime/dist/client-console', REQUIRED_CLIENT_CONSOLE_FILES.at(-1)), '/* metrics.js */');
    await assert.rejects(() => assertCoreIncludesViewer(root, 'empty-viewer-dir'), /CORE_VIEWER_MISSING.*empty/);

    await writeFile(join(root, 'dist/runtime/dist/viewer/index.html'), '<html></html>');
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
