import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  compareSemver,
  selectReleaseUpdate,
  isAllowedGitHubAssetUrl,
  createPluginUpdater,
} from '../src/plugin-updater.mjs';

test('compareSemver orders stable and prerelease versions accurately', () => {
  assert.equal(compareSemver('0.3.0-rc.34', '0.3.0-rc.33'), 1);
  assert.equal(compareSemver('0.3.0-rc.9', '0.3.0-rc.10'), -1);
  assert.equal(compareSemver('0.3.0', '0.3.0-rc.34'), 1);
  assert.equal(compareSemver('v0.3.0-rc.33', '0.3.0-rc.33'), 0);
  assert.equal(compareSemver('0.3.1-rc.1', '0.3.0'), 1);
});

test('selectReleaseUpdate filters channels, drafts, and enforces GitHub HTTPS asset URLs', () => {
  const releases = [
    {
      tag_name: 'v0.3.0-rc.99',
      draft: true,
      prerelease: true,
      assets: [{ name: 'jcs130-dsh-minecraft-agent-0.3.0-rc.99.tgz', browser_download_url: 'https://github.com/jcs130/dsh-minecraft-agent/releases/download/v0.3.0-rc.99/jcs130-dsh-minecraft-agent-0.3.0-rc.99.tgz' }],
    },
    {
      tag_name: 'v0.3.0-rc.35',
      draft: false,
      prerelease: true,
      assets: [{ name: 'jcs130-dsh-minecraft-agent-0.3.0-rc.35.tgz', browser_download_url: 'http://github.com/insecure.tgz' }],
    },
    {
      tag_name: 'v0.3.0-rc.34',
      draft: false,
      prerelease: true,
      html_url: 'https://github.com/jcs130/dsh-minecraft-agent/releases/tag/v0.3.0-rc.34',
      body: 'Release notes rc.34',
      assets: [
        { name: 'jcs130-dsh-minecraft-agent-0.3.0-rc.34.tgz', browser_download_url: 'https://github.com/jcs130/dsh-minecraft-agent/releases/download/v0.3.0-rc.34/jcs130-dsh-minecraft-agent-0.3.0-rc.34.tgz' },
        { name: 'jcs130-dsh-minecraft-agent-0.3.0-rc.34.tgz.sha256', browser_download_url: 'https://github.com/jcs130/dsh-minecraft-agent/releases/download/v0.3.0-rc.34/jcs130-dsh-minecraft-agent-0.3.0-rc.34.tgz.sha256' },
      ],
    },
    {
      tag_name: 'v0.2.9',
      draft: false,
      prerelease: false,
      assets: [{ name: 'jcs130-dsh-minecraft-agent-0.2.9.tgz', browser_download_url: 'https://github.com/jcs130/dsh-minecraft-agent/releases/download/v0.2.9/jcs130-dsh-minecraft-agent-0.2.9.tgz' }],
    },
  ];
  assert.equal(isAllowedGitHubAssetUrl('https://objects.githubusercontent.com/file.tgz'), true);
  assert.equal(isAllowedGitHubAssetUrl('https://evil.example/file.tgz'), false);
  assert.equal(selectReleaseUpdate(releases, '0.3.0-rc.33', { channel: 'prerelease' })?.version, '0.3.0-rc.34');
  assert.equal(selectReleaseUpdate(releases, '0.3.0-rc.33', { channel: 'stable' }), null);
  assert.equal(selectReleaseUpdate(releases, '0.2.8', { channel: 'stable' })?.version, '0.2.9');
});

test('updater checks, verifies SHA-256, stops running body, installs via pluginManager, and rejects bad digests', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-mc-updater-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const tarballBytes = Buffer.from('fixture-tarball-contents-for-rc34');
  const validDigest = createHash('sha256').update(tarballBytes).digest('hex');
  let servedDigest = `${validDigest}  jcs130-dsh-minecraft-agent-0.3.0-rc.34.tgz\n`;

  const server = createServer((req, res) => {
    if (req.url === '/repos/jcs130/dsh-minecraft-agent/releases?per_page=15') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify([{
        tag_name: 'v0.3.0-rc.34',
        draft: false,
        prerelease: true,
        html_url: 'https://github.com/jcs130/dsh-minecraft-agent/releases/tag/v0.3.0-rc.34',
        body: 'Fixes startup and adds System 1',
        assets: [
          {
            name: 'jcs130-dsh-minecraft-agent-0.3.0-rc.34.tgz',
            browser_download_url: 'https://github.com/jcs130/dsh-minecraft-agent/releases/download/v0.3.0-rc.34/jcs130-dsh-minecraft-agent-0.3.0-rc.34.tgz',
          },
          {
            name: 'jcs130-dsh-minecraft-agent-0.3.0-rc.34.tgz.sha256',
            browser_download_url: 'https://github.com/jcs130/dsh-minecraft-agent/releases/download/v0.3.0-rc.34/jcs130-dsh-minecraft-agent-0.3.0-rc.34.tgz.sha256',
          },
        ],
      }]));
      return;
    }
    if (req.url === '/jcs130/dsh-minecraft-agent/releases/download/v0.3.0-rc.34/jcs130-dsh-minecraft-agent-0.3.0-rc.34.tgz') {
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      res.end(tarballBytes);
      return;
    }
    if (req.url === '/jcs130/dsh-minecraft-agent/releases/download/v0.3.0-rc.34/jcs130-dsh-minecraft-agent-0.3.0-rc.34.tgz.sha256') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end(servedDigest);
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  t.after(() => { server.closeAllConnections?.(); return new Promise(resolve => server.close(resolve)); });

  const localFetch = (url, init) => {
    const u = new URL(String(url));
    return fetch(`http://127.0.0.1:${port}${u.pathname}${u.search}`, init);
  };

  // 1. Checksum mismatch fails closed, deletes .tmp, and never calls stopRunning or pluginManager.
  servedDigest = `${'0'.repeat(64)}  jcs130-dsh-minecraft-agent-0.3.0-rc.34.tgz\n`;
  let stops = 0, installs = 0;
  const badUpdater = createPluginUpdater({
    directory: join(dir, 'bad'),
    currentVersion: '0.3.0-rc.33',
    fetchImpl: localFetch,
    stopRunning: async () => { stops++; },
    pluginManager: { async installBundle() { installs++; return { application: 'applied' }; } },
  });
  const badRes = await badUpdater.install();
  assert.equal(badRes.phase, 'error');
  assert.match(badRes.error, /SHA-256/);
  assert.equal(stops, 0);
  assert.equal(installs, 0);
  const badFiles = await readdir(join(dir, 'bad', 'updates', '0.3.0-rc.34'));
  assert.deepEqual(badFiles, []);

  // 2. Valid digest verifies tarball, stops running body, and applies via pluginManager.
  servedDigest = `${validDigest}  jcs130-dsh-minecraft-agent-0.3.0-rc.34.tgz\n`;
  const callOrder = [];
  const goodUpdater = createPluginUpdater({
    directory: join(dir, 'good'),
    currentVersion: '0.3.0-rc.33',
    fetchImpl: localFetch,
    stopRunning: async () => { callOrder.push('stop'); },
    pluginManager: {
      async installBundle(spec, opts) {
        callOrder.push(`install:${opts.activate}`);
        assert.equal(existsSync(spec), true);
        return { application: 'restart-required', restartReason: 'package-moved' };
      },
    },
  });
  const goodRes = await goodUpdater.install();
  assert.deepEqual(callOrder, ['stop', 'install:true']);
  assert.equal(goodRes.phase, 'restart-required');
  assert.equal(goodRes.installedVersion, '0.3.0-rc.34');
  assert.equal(goodRes.restartRequired, true);

  // 3. Missing pluginManager still verifies download and surfaces manual command.
  const manualUpdater = createPluginUpdater({
    directory: join(dir, 'manual'),
    currentVersion: '0.3.0-rc.33',
    fetchImpl: localFetch,
    stopRunning: async () => {},
  });
  const manualRes = await manualUpdater.install();
  assert.equal(manualRes.phase, 'manual-required');
  assert.equal(existsSync(manualRes.downloadedPath), true);
  assert.match(manualRes.manualCommand, /^npm install -g https:\/\/github\.com\//);

  // 4. maybeAutoCheck skips auto-install when busy or when autoInstallUpdates is false.
  let busyInstalls = 0;
  const autoUpdater = createPluginUpdater({
    directory: join(dir, 'auto'),
    currentVersion: '0.3.0-rc.33',
    fetchImpl: localFetch,
    pluginManager: { async installBundle() { busyInstalls++; return { application: 'applied' }; } },
  });
  const noAuto = await autoUpdater.maybeAutoCheck({ autoCheckUpdates: true, autoInstallUpdates: false, isBusy: () => false });
  assert.equal(noAuto.updateAvailable, true);
  assert.equal(busyInstalls, 0);
  await autoUpdater.maybeAutoCheck({ autoCheckUpdates: true, autoInstallUpdates: true, isBusy: () => true });
  assert.equal(busyInstalls, 0);
});
