/** Explicit, SHA-256 verified GitHub release checker & updater for `@jcs130/dsh-minecraft-agent`. */
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, readFileSync } from 'node:fs';
import { mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Readable, Transform } from 'node:stream';

const PACKAGE_NAME = '@jcs130/dsh-minecraft-agent';
const DEFAULT_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const CHECK_TIMEOUT_MS = 10_000;
const DOWNLOAD_TIMEOUT_MS = 120_000;
const MAX_TARBALL_BYTES = 150 * 1024 * 1024;
const TARBALL_NAME_RE = /^jcs130-dsh-minecraft-agent-([\w.-]+)\.tgz$/;
const manualInstructions = '在当前 DSH 配置的“插件 → 添加插件”中选择已校验的本地一体包，按提示重启。';
const validChannel = channel => channel === 'stable' || channel === 'prerelease';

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
  if (!Array.isArray(releases) || !validChannel(channel)) return null;
  let best = null;
  for (const release of releases) {
    if (!release || release.draft) continue;
    const tag = String(release.tag_name ?? '').trim();
    const version = tag.replace(/^v/i, '');
    const parsed = parseSemver(version);
    if (!parsed || compareSemver(version, currentVersion) <= 0) continue;
    const prerelease = Boolean(release.prerelease || parsed.pre.length);
    if (channel === 'stable' && prerelease) continue;
    const assets = Array.isArray(release.assets) ? release.assets : [];
    const tgz = assets.find(a => TARBALL_NAME_RE.exec(String(a?.name ?? ''))?.[1] === version
      && isAllowedGitHubAssetUrl(a?.browser_download_url));
    if (!tgz) continue;
    const shaAsset = assets.find(a => a?.name === `${tgz.name}.sha256`
      && isAllowedGitHubAssetUrl(a?.browser_download_url));
    if (!best || compareSemver(version, best.version) > 0) {
      best = {
        tag,
        version,
        prerelease,
        htmlUrl: isAllowedGitHubAssetUrl(release.html_url) ? release.html_url : '',
        publishedAt: typeof release.published_at === 'string' ? release.published_at : null,
        notes: String(release.body ?? '').trim().slice(0, 2000),
        tarballName: tgz.name,
        tarballUrl: tgz.browser_download_url,
        sha256Url: shaAsset ? shaAsset.browser_download_url : null,
        sha256: /^sha256:[a-f0-9]{64}$/i.test(tgz.digest) ? tgz.digest.slice(7).toLowerCase() : null,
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
  // A staged change belongs to this running adapter and this DSH profile only.
  const scope = createHash('sha256').update(JSON.stringify([resolve(directory), repo, currentVersion])).digest('hex');
  const state = {
    scope,
    channel: 'prerelease',
    checkedAt: null,
    latest: null,
    phase: 'idle',
    error: null,
    installedVersion: null,
    downloadedPath: null,
    restartRequired: false,
    restartReason: null,
  };
  try {
    if (existsSync(stateFile)) {
      const saved = JSON.parse(readFileSync(stateFile, 'utf8'));
      if (saved?.scope === scope) {
        // Legacy caches have no channel. Never reuse an RC selection as a stable update.
        if (validChannel(saved.channel)) {
          state.channel = saved.channel;
          state.checkedAt = typeof saved.checkedAt === 'string' ? saved.checkedAt : null;
          state.latest = saved.latest && typeof saved.latest === 'object' ? saved.latest : null;
        }
        if (parseSemver(saved.installedVersion) && compareSemver(saved.installedVersion, currentVersion) > 0) {
          state.installedVersion = saved.installedVersion;
          state.restartRequired = saved.restartRequired === true;
          state.restartReason = state.restartRequired ? saved.restartReason ?? 'package-moved' : null;
          state.phase = state.restartRequired ? 'restart-required' : 'applied';
        }
      }
    }
  } catch { /* Ignore corrupt cached update state; recheck cleanly on demand. */ }

  let inFlightCheck = null;
  let inFlightInstall = false;

  const persist = async () => {
    try {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const tmp = `${stateFile}.${process.pid}.tmp`;
      await writeFile(tmp, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
      await rename(tmp, stateFile);
    } catch { /* Best-effort cache persistence. */ }
  };

  const installed = () => state.installedVersion ?? currentVersion;

  const canAutoInstall = () => typeof pluginManager?.installBundle === 'function';

  const status = ({ channel = state.channel } = {}) => {
    const sameChannel = state.channel === channel;
    const updateAvailable = Boolean(sameChannel && !state.restartRequired && parseSemver(state.latest?.version)
      && compareSemver(state.latest.version, installed()) > 0);
    const latest = updateAvailable ? { ...state.latest } : null;
    return {
      channel,
      currentVersion,
      updateAvailable,
      latest,
      phase: state.restartRequired ? 'restart-required' : sameChannel ? state.phase : 'idle',
      installing: Boolean(inFlightInstall),
      error: sameChannel ? state.error : null,
      checkedAt: sameChannel ? state.checkedAt : null,
      installedVersion: state.installedVersion,
      downloadedPath: sameChannel ? state.downloadedPath : null,
      restartRequired: state.restartRequired,
      restartReason: state.restartReason,
      canAutoInstall: canAutoInstall(),
      manualCommand: sameChannel && state.phase === 'manual-required' ? manualInstructions : null,
    };
  };

  const refresh = async (channel, force) => {
    if (!force && state.channel === channel && state.checkedAt && !state.error) {
      const ageMs = Date.now() - Date.parse(state.checkedAt);
      if (Number.isFinite(ageMs) && ageMs >= 0 && ageMs < checkIntervalMs) return status();
    }
    Object.assign(state, { channel, phase: 'checking', error: null, checkedAt: null, latest: null, downloadedPath: null });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(Error('Update check timed out')), CHECK_TIMEOUT_MS);
    try {
      const response = await fetchImpl(`https://api.github.com/repos/${repo}/releases?per_page=15`, {
        method: 'GET', signal: controller.signal,
        headers: { accept: 'application/vnd.github+json', 'user-agent': 'dsh-minecraft-agent-updater' },
      });
      if (!response.ok) throw Error(`GitHub API ${response.status}`);
      const releases = await response.json();
      if (!Array.isArray(releases)) throw Error('GitHub 发布列表格式无效');
      state.latest = selectReleaseUpdate(releases, installed(), { channel });
      state.checkedAt = new Date().toISOString();
      state.phase = state.restartRequired ? 'restart-required' : 'idle';
    } catch (err) {
      log?.warn?.('Plugin update check failed: %s', err?.message ?? String(err));
      state.phase = 'error';
      state.error = `检查更新失败：${err?.message ?? '网络或 GitHub 响应异常'}`;
    } finally {
      clearTimeout(timer);
    }
    await persist();
    return status();
  };

  const busy = channel => ({ ...status({ channel }), error: '正在检查或安装更新，请稍后重试。' });
  const check = async ({ channel = 'prerelease', force = false } = {}) => {
    if (!validChannel(channel)) throw Error('INVALID_PROFILE');
    if (inFlightInstall) return busy(channel);
    if (inFlightCheck) {
      if (inFlightCheck.channel === channel) return inFlightCheck.promise;
      await inFlightCheck.promise;
      return check({ channel, force });
    }
    const promise = refresh(channel, force).finally(() => { inFlightCheck = null; });
    inFlightCheck = { channel, promise };
    return promise;
  };

  const downloadVerifiedTarball = async latest => {
    if (!isAllowedGitHubAssetUrl(latest.tarballUrl)) throw Error('INVALID_ASSET_URL');
    const targetDir = join(updatesDir, latest.version);
    await mkdir(targetDir, { recursive: true, mode: 0o700 });
    const finalPath = join(targetDir, latest.tarballName);
    const tmpPath = `${finalPath}.tmp`;

    let expectedSha256 = latest.sha256;
    if (latest.sha256Url) {
      if (!isAllowedGitHubAssetUrl(latest.sha256Url)) throw Error('INVALID_ASSET_URL');
      const c = new AbortController();
      const t = setTimeout(() => c.abort(Error('SHA-256 download timed out')), CHECK_TIMEOUT_MS);
      try {
        const res = await fetchImpl(latest.sha256Url, { method: 'GET', signal: c.signal });
        if (!res.ok) throw Error(`SHA-256 HTTP ${res.status}`);
        expectedSha256 = parseSha256Text(await res.text());
        if (!expectedSha256 || latest.sha256 && latest.sha256 !== expectedSha256) throw Error('CHECKSUM_MISMATCH');
      } finally {
        clearTimeout(t);
      }
    }

    if (!expectedSha256) throw Error('未找到可验证的 SHA-256，请稍后重新检查发布包。');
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
      if (actualSha256 !== expectedSha256) {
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

  const install = async ({ channel = 'prerelease', version, isBusy } = {}) => {
    if (!validChannel(channel)) throw Error('INVALID_PROFILE');
    if (state.restartRequired) return status({ channel });
    if (inFlightInstall || inFlightCheck) return busy(channel);
    const assertIdle = () => {
      if (isBusy?.()) throw Error('请先停止 Minecraft 并等待停止完成。');
    };
    inFlightInstall = true;
    try {
      assertIdle();
      const checked = await refresh(channel, true);
      if (!checked.error) {
        const latest = checked.latest;
        if (version !== undefined && (!latest || version !== latest.version))
          throw Error('发布版本或通道已变更，请重新检查并确认要安装的版本。');
        if (latest) {
          assertIdle();
          state.phase = 'downloading';
          const tgzPath = await downloadVerifiedTarball(latest);
          state.downloadedPath = tgzPath;
          assertIdle();
          if (!canAutoInstall()) {
            state.phase = 'manual-required';
          } else {
            state.phase = 'installing';
            // Quick setup holds the launch lock. Calling stop() here would re-enter that lock.
            if (!isBusy) await stopRunning?.();
            const change = await pluginManager.installBundle(tgzPath, { enabled: true });
            if (!['applied', 'restart-required'].includes(change?.application)) {
              throw Error(String(change?.error?.code ?? change?.application ?? '插件管理器未确认安装'));
            }
            if ((change.bundle !== undefined && change.bundle !== PACKAGE_NAME)
              || (change.version !== undefined && change.version !== latest.version))
              throw Error('插件管理器返回的包名或版本与所选发布包不符，请检查本地插件。');
            state.phase = change.application;
            state.installedVersion = latest.version;
            state.restartRequired = change.application === 'restart-required';
            state.restartReason = state.restartRequired ? change.restartReason ?? 'package-moved' : null;
          }
        }
      }
    } catch (err) {
      log?.warn?.('Plugin update install failed: %s', err?.message ?? String(err));
      state.phase = 'error';
      state.error = err?.message === 'CHECKSUM_MISMATCH'
        ? '安装包 SHA-256 校验不匹配，已中止更新并清理临时文件。'
        : `更新安装失败：${err?.message ?? '未知错误'}`;
    } finally {
      await persist();
      inFlightInstall = false;
    }
    return status();
  };

  const maybeAutoCheck = async ({ autoCheckUpdates = true, autoInstallUpdates = false, channel = 'prerelease', isBusy, runInstall = install } = {}) => {
    if (!autoCheckUpdates) return status({ channel });
    const res = await check({ channel });
    if (!res.error && autoInstallUpdates && res.updateAvailable && canAutoInstall() && !isBusy?.()) {
      return runInstall({ channel, version: res.latest.version, isBusy });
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
