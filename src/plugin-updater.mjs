/** Explicit, SHA-256 verified GitHub release checker & updater for `@jcs130/dsh-minecraft-agent`. */
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, readFileSync } from 'node:fs';
import { mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Readable, Transform } from 'node:stream';

const PACKAGE_NAME = '@jcs130/dsh-minecraft-agent';
const DEFAULT_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const CHECK_TIMEOUT_MS = 10_000;
const DOWNLOAD_TIMEOUT_MS = 120_000;
const MAX_TARBALL_BYTES = 150 * 1024 * 1024;
const TARBALL_NAME_RE = /^jcs130-dsh-minecraft-agent-([\w.-]+)\.tgz$/;

function parseSemver(raw) {
  const clean = String(raw ?? '').trim().replace(/^v/i, '');
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(clean);
  if (!match) return null;
  const pre = match[4]
    ? match[4].split('.').map(part => (/^\d+$/.test(part) ? Number(part) : part))
    : [];
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    pre,
    raw: clean,
  };
}

/** Compare two semver strings (`-1`, `0`, `1`). Release > prerelease of same `major.minor.patch`. */
export function compareSemver(a, b) {
  const pa = parseSemver(a), pb = parseSemver(b);
  if (!pa || !pb) return String(a ?? '').localeCompare(String(b ?? ''));
  for (const key of ['major', 'minor', 'patch']) {
    if (pa[key] !== pb[key]) return pa[key] > pb[key] ? 1 : -1;
  }
  if (!pa.pre.length && !pb.pre.length) return 0;
  if (!pa.pre.length) return 1;
  if (!pb.pre.length) return -1;
  const len = Math.max(pa.pre.length, pb.pre.length);
  for (let i = 0; i < len; i++) {
    const x = pa.pre[i], y = pb.pre[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    const nx = typeof x === 'number', ny = typeof y === 'number';
    if (nx && ny) return x > y ? 1 : -1;
    if (nx !== ny) return nx ? -1 : 1;
    return String(x) > String(y) ? 1 : -1;
  }
  return 0;
}

export function isAllowedGitHubAssetUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl ?? ''));
    if (u.protocol !== 'https:' || u.username || u.password) return false;
    const host = u.hostname.toLowerCase();
    return host === 'github.com'
      || host.endsWith('.githubusercontent.com')
      || host === 'api.github.com';
  } catch {
    return false;
  }
}

/** Select the newest valid GitHub release strictly newer than `currentVersion`. */
export function selectReleaseUpdate(releases, currentVersion, { channel = 'prerelease' } = {}) {
  if (!Array.isArray(releases)) return null;
  let best = null;
  for (const release of releases) {
    if (!release || release.draft) continue;
    if (channel === 'stable' && release.prerelease) continue;
    const tag = String(release.tag_name ?? '').trim();
    const version = tag.replace(/^v/i, '');
    if (!parseSemver(version) || compareSemver(version, currentVersion) <= 0) continue;
    const assets = Array.isArray(release.assets) ? release.assets : [];
    const tgz = assets.find(a => TARBALL_NAME_RE.test(String(a?.name ?? ''))
      && isAllowedGitHubAssetUrl(a?.browser_download_url));
    if (!tgz) continue;
    const shaAsset = assets.find(a => a?.name === `${tgz.name}.sha256`
      && isAllowedGitHubAssetUrl(a?.browser_download_url));
    if (!best || compareSemver(version, best.version) > 0) {
      best = {
        tag,
        version,
        prerelease: Boolean(release.prerelease),
        htmlUrl: isAllowedGitHubAssetUrl(release.html_url) ? release.html_url : '',
        publishedAt: typeof release.published_at === 'string' ? release.published_at : null,
        notes: String(release.body ?? '').trim().slice(0, 2000),
        tarballName: tgz.name,
        tarballUrl: tgz.browser_download_url,
        sha256Url: shaAsset ? shaAsset.browser_download_url : null,
      };
    }
  }
  return best;
}

function parseSha256Text(raw) {
  const match = /\b([a-f0-9]{64})\b/i.exec(String(raw ?? ''));
  return match ? match[1].toLowerCase() : null;
}

/** Create a serialized release checker and updater persisted in `directory/update-state.json`. */
export function createPluginUpdater({
  directory,
  currentVersion,
  repo = 'jcs130/dsh-minecraft-agent',
  fetchImpl = fetch,
  pluginManager,
  stopRunning,
  log,
  checkIntervalMs = DEFAULT_CHECK_INTERVAL_MS,
}) {
  const stateFile = join(directory, 'update-state.json');
  const updatesDir = join(directory, 'updates');
  let state = {
    checkedAt: null,
    latest: null,
    phase: 'idle',
    error: null,
    installedVersion: null,
    downloadedPath: null,
    restartRequired: false,
    restartReason: null,
    manualCommand: null,
  };
  try {
    if (existsSync(stateFile)) {
      const saved = JSON.parse(readFileSync(stateFile, 'utf8'));
      if (saved && typeof saved === 'object') {
        state = {
          ...state,
          checkedAt: typeof saved.checkedAt === 'string' ? saved.checkedAt : null,
          latest: saved.latest && typeof saved.latest === 'object' ? saved.latest : null,
          installedVersion: typeof saved.installedVersion === 'string' ? saved.installedVersion : null,
          downloadedPath: typeof saved.downloadedPath === 'string' ? saved.downloadedPath : null,
          restartRequired: Boolean(saved.restartRequired),
          restartReason: typeof saved.restartReason === 'string' ? saved.restartReason : null,
          manualCommand: typeof saved.manualCommand === 'string' ? saved.manualCommand : null,
        };
      }
    }
  } catch { /* Ignore corrupt cached update state; recheck cleanly on demand. */ }

  let inFlightCheck = null;
  let inFlightInstall = null;

  const persist = async () => {
    try {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const tmp = `${stateFile}.${process.pid}.tmp`;
      await writeFile(tmp, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
      await rename(tmp, stateFile);
    } catch { /* Best-effort cache persistence. */ }
  };

  const hasNewerLatest = () => {
    if (!state.latest?.version || !parseSemver(state.latest.version)) return false;
    return compareSemver(state.latest.version, currentVersion) > 0;
  };

  const canAutoInstall = () => typeof pluginManager?.installBundle === 'function';

  const status = () => {
    const updateAvailable = hasNewerLatest();
    const latest = updateAvailable ? state.latest : null;
    const manualCommand = latest ? `npm install -g ${latest.tarballUrl}` : state.manualCommand;
    return {
      currentVersion,
      updateAvailable,
      latest,
      phase: state.phase,
      error: state.error,
      checkedAt: state.checkedAt,
      installedVersion: state.installedVersion,
      downloadedPath: state.downloadedPath,
      restartRequired: state.restartRequired,
      restartReason: state.restartReason,
      canAutoInstall: canAutoInstall(),
      manualCommand,
    };
  };

  const check = async ({ channel = 'prerelease', force = false } = {}) => {
    if (!force && state.checkedAt) {
      const ageMs = Date.now() - Date.parse(state.checkedAt);
      if (Number.isFinite(ageMs) && ageMs >= 0 && ageMs < checkIntervalMs) {
        return status();
      }
    }
    if (inFlightCheck) return inFlightCheck;
    inFlightCheck = (async () => {
      const prevPhase = state.phase;
      state.phase = 'checking';
      state.error = null;
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(Error('Update check timed out')), CHECK_TIMEOUT_MS);
        try {
          const url = `https://api.github.com/repos/${repo}/releases?per_page=15`;
          const response = await fetchImpl(url, {
            method: 'GET',
            signal: controller.signal,
            headers: {
              accept: 'application/vnd.github+json',
              'user-agent': 'dsh-minecraft-agent-updater',
            },
          });
          if (!response.ok) throw Error(`GitHub API ${response.status}`);
          const releases = await response.json();
          const latest = selectReleaseUpdate(releases, currentVersion, { channel });
          state.checkedAt = new Date().toISOString();
          state.latest = latest;
          state.manualCommand = latest ? `npm install -g ${latest.tarballUrl}` : null;
          state.phase = prevPhase === 'restart-required' || prevPhase === 'applied' ? prevPhase : 'idle';
          state.error = null;
          await persist();
        } finally {
          clearTimeout(timer);
        }
      } catch (err) {
        log?.warn?.('Plugin update check failed: %s', err?.message ?? String(err));
        state.phase = 'error';
        state.error = `检查更新失败：${err?.message ?? '网络或 GitHub 响应异常'}`;
      }
      return status();
    })().finally(() => { inFlightCheck = null; });
    return inFlightCheck;
  };

  const downloadVerifiedTarball = async latest => {
    if (!isAllowedGitHubAssetUrl(latest.tarballUrl)) throw Error('INVALID_ASSET_URL');
    const targetDir = join(updatesDir, latest.version);
    await mkdir(targetDir, { recursive: true, mode: 0o700 });
    const finalPath = join(targetDir, latest.tarballName);
    const tmpPath = `${finalPath}.tmp`;

    let expectedSha256 = null;
    if (latest.sha256Url) {
      if (!isAllowedGitHubAssetUrl(latest.sha256Url)) throw Error('INVALID_ASSET_URL');
      const c = new AbortController();
      const t = setTimeout(() => c.abort(Error('SHA-256 download timed out')), CHECK_TIMEOUT_MS);
      try {
        const res = await fetchImpl(latest.sha256Url, { method: 'GET', signal: c.signal });
        if (!res.ok) throw Error(`SHA-256 HTTP ${res.status}`);
        expectedSha256 = parseSha256Text(await res.text());
        if (!expectedSha256) throw Error('CHECKSUM_MISMATCH');
      } finally {
        clearTimeout(t);
      }
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(Error('Download timed out')), DOWNLOAD_TIMEOUT_MS);
    try {
      const response = await fetchImpl(latest.tarballUrl, { method: 'GET', signal: controller.signal });
      if (!response.ok || !response.body) throw Error(`Tarball HTTP ${response.status}`);
      const hash = createHash('sha256');
      let total = 0;
      const meterAndHash = new Transform({
        transform(chunk, _encoding, callback) {
          total += chunk.byteLength;
          if (total > MAX_TARBALL_BYTES) {
            callback(Error('Downloaded tarball exceeds size bound'));
            return;
          }
          hash.update(chunk);
          callback(null, chunk);
        },
      });
      const bodyStream = typeof response.body.getReader === 'function'
        ? Readable.fromWeb(response.body)
        : response.body;
      await pipeline(bodyStream, meterAndHash, createWriteStream(tmpPath, { mode: 0o600 }));
      const actualSha256 = hash.digest('hex').toLowerCase();
      if (expectedSha256 && actualSha256 !== expectedSha256) {
        throw Error('CHECKSUM_MISMATCH');
      }
      await rename(tmpPath, finalPath);
      return finalPath;
    } catch (err) {
      await unlink(tmpPath).catch(() => {});
      throw err;
    } finally {
      clearTimeout(timer);
    }
  };

  const install = async ({ channel = 'prerelease' } = {}) => {
    if (inFlightInstall) return inFlightInstall;
    inFlightInstall = (async () => {
      try {
        const checked = await check({ channel, force: true });
        if (checked.error) return checked;
        if (!hasNewerLatest()) return status();
        const latest = state.latest;
        state.phase = 'downloading';
        state.error = null;
        const tgzPath = await downloadVerifiedTarball(latest);
        state.downloadedPath = tgzPath;
        state.manualCommand = `npm install -g ${latest.tarballUrl}`;

        state.phase = 'installing';
        try { await stopRunning?.(); } catch (err) {
          log?.warn?.('Stopping active agent before update failed: %s', err?.message ?? String(err));
        }

        if (!canAutoInstall()) {
          state.phase = 'manual-required';
          state.error = null;
          await persist();
          return status();
        }

        const change = await pluginManager.installBundle(tgzPath, { activate: true });
        if (change?.application === 'applied') {
          state.phase = 'applied';
          state.installedVersion = latest.version;
          state.restartRequired = false;
          state.restartReason = null;
        } else if (change?.application === 'restart-required') {
          state.phase = 'restart-required';
          state.installedVersion = latest.version;
          state.restartRequired = true;
          state.restartReason = change.restartReason ?? 'package-moved';
        } else {
          const reason = change?.error?.diagnostic ?? change?.error?.code ?? change?.application ?? 'install failed';
          throw Error(String(reason));
        }
        state.error = null;
        await persist();
        return status();
      } catch (err) {
        const msg = err?.message === 'CHECKSUM_MISMATCH'
          ? '安装包 SHA-256 校验不匹配，已中止更新并清理临时文件。'
          : `更新安装失败：${err?.message ?? '未知错误'}`;
        log?.warn?.('Plugin update install failed: %s', err?.message ?? String(err));
        state.phase = 'error';
        state.error = msg;
        await persist();
        return status();
      }
    })().finally(() => { inFlightInstall = null; });
    return inFlightInstall;
  };

  const maybeAutoCheck = async ({ autoCheckUpdates = true, autoInstallUpdates = false, channel = 'prerelease', isBusy } = {}) => {
    if (!autoCheckUpdates) return status();
    const res = await check({ channel, force: false });
    if (autoInstallUpdates && res.updateAvailable && canAutoInstall() && !isBusy?.()) {
      return install({ channel });
    }
    return res;
  };

  return {
    status,
    check,
    install,
    maybeAutoCheck,
  };
}
