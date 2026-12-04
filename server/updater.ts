import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DATA_DIR } from './config.js';
import { st } from './i18n.js';
import { logError, logInfo } from './logger.js';
import { fetchSmart, fetchWithRoute, resolveRoutes } from './network.js';
import type {
  AppUpdateSnapshot,
  ReleaseAssetInfo,
  ReleaseAssetKind,
  UpdateCheckResult,
  UpdateDownloadStatus,
} from './types.js';

export const GITHUB_REPO_OWNER = 'LLLH73';
export const GITHUB_REPO_NAME = 'OSU-Manager-';
export const GITHUB_REPO_URL = `https://github.com/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}`;
export const GITHUB_RELEASES_URL = `${GITHUB_REPO_URL}/releases`;
export const GITHUB_LATEST_API_URL = `https://api.github.com/repos/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}/releases/latest`;
export const GITHUB_RELEASES_LIST_API_URL = `https://api.github.com/repos/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}/releases?per_page=5`;

const ALLOWED_DOWNLOAD_HOSTS: ReadonlySet<string> = new Set([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'api.github.com',
]);

const KIND_PRIORITY: Record<ReleaseAssetKind, number> = {
  setup: 0,
  portable: 1,
  zip: 2,
  other: 3,
};

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const updaterEvents = new EventEmitter();

let cachedAppVersion: string | null = null;
let checking = false;
let lastError: string | null = null;
let lastCheckResult: UpdateCheckResult | null = null;
let inflightCheckPromise: Promise<UpdateCheckResult> | null = null;

let activeAbortController: AbortController | null = null;
let activePartPath: string | null = null;
let activeWriteStream: fs.WriteStream | null = null;
let downloadRunId = 0;

let downloadStatus: UpdateDownloadStatus = createIdleDownloadStatus();

function createIdleDownloadStatus(): UpdateDownloadStatus {
  return {
    state: 'idle',
    version: null,
    assetName: null,
    downloadUrl: null,
    savePath: null,
    downloadedBytes: 0,
    totalBytes: null,
    progress: 0,
    speedBps: 0,
    routeUsed: null,
    startedAt: null,
    finishedAt: null,
    error: null,
  };
}

export function getCurrentAppVersion(): string {
  if (cachedAppVersion) return cachedAppVersion;
  try {
    const pkgPath = path.resolve(__dirname, '..', 'package.json');
    const raw = fs.readFileSync(pkgPath, 'utf8');
    const parsed = JSON.parse(raw) as { version?: string };
    if (typeof parsed.version === 'string' && parsed.version.trim()) {
      cachedAppVersion = parsed.version.trim().replace(/^[vV]/, '');
      return cachedAppVersion;
    }
  } catch {
    // Fallback to constant below
  }
  cachedAppVersion = '1.17.1';
  return cachedAppVersion;
}

interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: Array<number | string>;
}

function parseSemver(input: string): ParsedSemver {
  const cleaned = input.trim().replace(/^[vV]/, '').split('+')[0];
  const dashIdx = cleaned.indexOf('-');
  const corePart = dashIdx >= 0 ? cleaned.slice(0, dashIdx) : cleaned;
  const prePart = dashIdx >= 0 ? cleaned.slice(dashIdx + 1) : '';
  const nums = corePart.split('.').map((seg) => {
    const n = Number.parseInt(seg, 10);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  });
  const prerelease = prePart
    ? prePart
        .split('.')
        .filter(Boolean)
        .map((seg) => (/^\d+$/.test(seg) ? Number.parseInt(seg, 10) : seg.toLowerCase()))
    : [];
  return {
    major: nums[0] ?? 0,
    minor: nums[1] ?? 0,
    patch: nums[2] ?? 0,
    prerelease,
  };
}

export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);

  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;

  const aPre = pa.prerelease;
  const bPre = pb.prerelease;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;

  const len = Math.max(aPre.length, bPre.length);
  for (let i = 0; i < len; i += 1) {
    const av = aPre[i];
    const bv = bPre[i];
    if (av === undefined) return -1;
    if (bv === undefined) return 1;
    if (av === bv) continue;
    const aNum = typeof av === 'number';
    const bNum = typeof bv === 'number';
    if (aNum && bNum) return av > bv ? 1 : -1;
    if (aNum !== bNum) return aNum ? -1 : 1;
    return String(av) > String(bv) ? 1 : -1;
  }
  return 0;
}

export function classifyReleaseAsset(name: string): ReleaseAssetKind | null {
  const trimmed = name.trim();
  if (!trimmed) return null;
  if (/\.(blockmap|yml|yaml|sha256|sig|asc)$/i.test(trimmed) || /^sha256sums\.txt$/i.test(trimmed)) {
    return null;
  }
  if (/setup.*\.exe$/i.test(trimmed)) return 'setup';
  if (/portable.*\.exe$/i.test(trimmed)) return 'portable';
  if (/\.zip$/i.test(trimmed)) return 'zip';
  if (/\.(exe|msi|7z|dmg|appimage|deb)$/i.test(trimmed)) return 'other';
  return null;
}

export function isAllowedGitHubDownloadUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (!ALLOWED_DOWNLOAD_HOSTS.has(host)) return false;
    if (host === 'github.com') {
      const prefix = `/${GITHUB_REPO_OWNER.toLowerCase()}/${GITHUB_REPO_NAME.toLowerCase()}/`;
      return parsed.pathname.toLowerCase().startsWith(prefix);
    }
    return true;
  } catch {
    return false;
  }
}

interface GitHubReleaseAssetPayload {
  id?: number;
  name?: string;
  size?: number;
  browser_download_url?: string;
  download_count?: number;
  content_type?: string;
}

interface GitHubReleasePayload {
  tag_name?: string;
  name?: string;
  body?: string;
  published_at?: string;
  html_url?: string;
  draft?: boolean;
  prerelease?: boolean;
  assets?: GitHubReleaseAssetPayload[];
}

function parseReleaseAssets(rawAssets: GitHubReleaseAssetPayload[] | undefined): ReleaseAssetInfo[] {
  if (!Array.isArray(rawAssets)) return [];
  const classified: ReleaseAssetInfo[] = [];
  const fallback: ReleaseAssetInfo[] = [];

  for (const item of rawAssets) {
    const name = typeof item?.name === 'string' ? item.name.trim() : '';
    const downloadUrl =
      typeof item?.browser_download_url === 'string' ? item.browser_download_url.trim() : '';
    if (!name || !downloadUrl || !isAllowedGitHubDownloadUrl(downloadUrl)) continue;

    const info: ReleaseAssetInfo = {
      id: Number(item.id) || 0,
      name,
      kind: 'other',
      size: Number(item.size) || 0,
      downloadUrl,
      downloadCount: Number(item.download_count) || 0,
      contentType: typeof item.content_type === 'string' ? item.content_type : 'application/octet-stream',
    };

    const kind = classifyReleaseAsset(name);
    if (kind) {
      classified.push({ ...info, kind });
    } else if (!/\.(blockmap|yml|yaml|sha256|sig|asc)$/i.test(name)) {
      fallback.push(info);
    }
  }

  const list = classified.length > 0 ? classified : fallback;
  list.sort((a, b) => {
    const diff = KIND_PRIORITY[a.kind] - KIND_PRIORITY[b.kind];
    if (diff !== 0) return diff;
    return a.name.localeCompare(b.name);
  });
  return list;
}

function buildResultFromRelease(
  payload: GitHubReleasePayload,
  currentVersion: string,
  routeUsed: 'direct' | 'proxy' | null,
): UpdateCheckResult {
  const tagName =
    typeof payload.tag_name === 'string' && payload.tag_name.trim()
      ? payload.tag_name.trim()
      : `v${currentVersion}`;
  const latestVersion = tagName.replace(/^[vV]/, '') || currentVersion;
  const assets = parseReleaseAssets(payload.assets);
  const recommendedAsset =
    assets.find((a) => a.kind === 'setup')?.name ??
    assets.find((a) => a.kind === 'portable')?.name ??
    assets.find((a) => a.kind === 'zip')?.name ??
    assets[0]?.name ??
    null;

  return {
    currentVersion,
    latestVersion,
    tagName,
    releaseName: (typeof payload.name === 'string' && payload.name.trim()) || tagName,
    releaseNotes: typeof payload.body === 'string' ? payload.body : '',
    publishedAt: typeof payload.published_at === 'string' ? payload.published_at : null,
    htmlUrl:
      typeof payload.html_url === 'string' && payload.html_url.trim()
        ? payload.html_url.trim()
        : GITHUB_RELEASES_URL,
    hasUpdate: compareSemver(latestVersion, currentVersion) > 0,
    checkedAt: new Date().toISOString(),
    routeUsed,
    assets,
    recommendedAsset,
  };
}

function emitUpdaterSnapshot(): void {
  updaterEvents.emit('update', getUpdateSnapshot());
}

export function getUpdateSnapshot(): AppUpdateSnapshot {
  return {
    currentVersion: getCurrentAppVersion(),
    repoUrl: GITHUB_REPO_URL,
    releasesUrl: GITHUB_RELEASES_URL,
    checking,
    lastError,
    check: lastCheckResult
      ? {
          ...lastCheckResult,
          assets: lastCheckResult.assets.map((a) => ({ ...a })),
        }
      : null,
    download: { ...downloadStatus },
  };
}

const GITHUB_API_HEADERS = {
  Accept: 'application/vnd.github+json',
  'X-GitHub-Api-Version': '2022-11-28',
  'User-Agent': 'OSU-Manager-Updater/1.0',
};

async function runCheckForUpdates(currentVersionOverride?: string): Promise<UpdateCheckResult> {
  const currentVersion = (currentVersionOverride || getCurrentAppVersion()).replace(/^[vV]/, '');
  checking = true;
  lastError = null;
  emitUpdaterSnapshot();

  try {
    let routeUsed: 'direct' | 'proxy' | null = null;
    const latestRes = await fetchSmart(
      GITHUB_LATEST_API_URL,
      { headers: GITHUB_API_HEADERS, timeoutMs: 15_000 },
      'global_first',
    );
    routeUsed = latestRes.routeUsed;

    if (latestRes.response.ok) {
      const payload = (await latestRes.response.json()) as GitHubReleasePayload;
      const result = buildResultFromRelease(payload, currentVersion, routeUsed);
      lastCheckResult = result;
      logInfo('updater', 'Checked GitHub latest release', {
        currentVersion,
        latestVersion: result.latestVersion,
        hasUpdate: result.hasUpdate,
        assets: result.assets.length,
        routeUsed,
      });
      return result;
    }

    const status = latestRes.response.status;
    await latestRes.response.body?.cancel().catch(() => {});

    if (status === 404) {
      const listRes = await fetchSmart(
        GITHUB_RELEASES_LIST_API_URL,
        { headers: GITHUB_API_HEADERS, timeoutMs: 15_000 },
        'global_first',
      );
      routeUsed = listRes.routeUsed;
      if (listRes.response.ok) {
        const listPayload = (await listRes.response.json()) as GitHubReleasePayload[];
        const firstRelease = Array.isArray(listPayload)
          ? listPayload.find((item) => item && !item.draft)
          : undefined;
        if (!firstRelease) {
          const emptyResult: UpdateCheckResult = {
            currentVersion,
            latestVersion: currentVersion,
            tagName: `v${currentVersion}`,
            releaseName: `v${currentVersion}`,
            releaseNotes: '',
            publishedAt: null,
            htmlUrl: GITHUB_RELEASES_URL,
            hasUpdate: false,
            checkedAt: new Date().toISOString(),
            routeUsed,
            assets: [],
            recommendedAsset: null,
          };
          lastCheckResult = emptyResult;
          return emptyResult;
        }
        const result = buildResultFromRelease(firstRelease, currentVersion, routeUsed);
        lastCheckResult = result;
        return result;
      }
      const listErrText = await listRes.response.text().catch(() => '');
      throw new Error(`GitHub Releases API HTTP ${listRes.response.status} ${listErrText.slice(0, 120)}`.trim());
    }

    if (status === 403 || status === 429) {
      const webRes = await fetchSmart(
        `${GITHUB_RELEASES_URL}/latest`,
        {
          redirect: 'manual',
          timeoutMs: 12_000,
          headers: { 'User-Agent': 'OSU-Manager-Updater/1.0' },
        },
        'global_first',
      );
      routeUsed = webRes.routeUsed;
      const location = webRes.response.headers.get('location') || '';
      await webRes.response.body?.cancel().catch(() => {});
      const tagMatch = location.match(/\/releases\/tag\/([^/?#]+)/i);
      if (tagMatch?.[1]) {
        const tagName = decodeURIComponent(tagMatch[1]);
        const latestVersion = tagName.replace(/^[vV]/, '') || currentVersion;
        const fallbackResult: UpdateCheckResult = {
          currentVersion,
          latestVersion,
          tagName,
          releaseName: tagName,
          releaseNotes: st(
            'GitHub API 当前触发速率限制，已通过 Release 页面定位最新版本，可点击下方按钮在浏览器中下载。',
            'GitHub API is rate-limited; resolved latest tag via web redirect. Use browser download below.',
          ),
          publishedAt: null,
          htmlUrl: location.startsWith('http') ? location : `${GITHUB_RELEASES_URL}/tag/${encodeURIComponent(tagName)}`,
          hasUpdate: compareSemver(latestVersion, currentVersion) > 0,
          checkedAt: new Date().toISOString(),
          routeUsed,
          assets: [],
          recommendedAsset: null,
        };
        lastCheckResult = fallbackResult;
        logInfo('updater', 'Resolved GitHub release via redirect fallback after rate limit', {
          latestVersion,
          hasUpdate: fallbackResult.hasUpdate,
        });
        return fallbackResult;
      }
      throw new Error(
        st(
          `GitHub API 速率受限 (HTTP ${status})，请稍后再试或检查代理`,
          `GitHub API rate-limited (HTTP ${status}); try again later or enable proxy`,
        ),
      );
    }

    throw new Error(`GitHub API HTTP ${status}`);
  } catch (err) {
    const msg =
      err instanceof Error
        ? err.message
        : st('检查更新失败，请检查网络连接或代理', 'Failed to check for updates; check network or proxy');
    lastError = msg;
    logError('updater', 'Failed to check for updates', { error: msg });
    throw new Error(msg);
  } finally {
    checking = false;
    emitUpdaterSnapshot();
  }
}

export async function checkForUpdates(options?: {
  currentVersionOverride?: string;
}): Promise<UpdateCheckResult> {
  if (!options?.currentVersionOverride && inflightCheckPromise) {
    return inflightCheckPromise;
  }
  const promise = runCheckForUpdates(options?.currentVersionOverride);
  if (!options?.currentVersionOverride) {
    inflightCheckPromise = promise;
    try {
      return await promise;
    } finally {
      inflightCheckPromise = null;
    }
  }
  return promise;
}

function resolveUpdateDownloadDir(): string {
  const userDownloads = path.join(os.homedir(), 'Downloads');
  try {
    fs.mkdirSync(userDownloads, { recursive: true });
    fs.accessSync(userDownloads, fs.constants.W_OK);
    return userDownloads;
  } catch {
    const fallbackDir = path.join(DATA_DIR, 'updates');
    fs.mkdirSync(fallbackDir, { recursive: true });
    return fallbackDir;
  }
}

function safeRemoveFile(filePath: string | null): void {
  if (!filePath) return;
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch {
    // Ignore cleanup errors
  }
}

function abortActiveDownload(): void {
  if (activeAbortController) {
    try {
      activeAbortController.abort();
    } catch {
      // Ignore abort errors
    }
    activeAbortController = null;
  }
  const stream = activeWriteStream;
  const part = activePartPath;
  activeWriteStream = null;
  activePartPath = null;
  if (stream) {
    if (part) {
      stream.once('close', () => safeRemoveFile(part));
    }
    if (!stream.destroyed) {
      stream.destroy();
    } else if (stream.closed) {
      safeRemoveFile(part);
    }
  } else {
    safeRemoveFile(part);
  }
}

async function destroyWriteStreamAndClean(
  stream: fs.WriteStream | null,
  partPath: string,
): Promise<void> {
  if (activeWriteStream === stream) activeWriteStream = null;
  if (stream) {
    if (!stream.closed) {
      await new Promise<void>((resolve) => {
        stream.once('close', () => resolve());
        if (!stream.destroyed) {
          stream.destroy();
        } else {
          resolve();
        }
      });
    }
  }
  safeRemoveFile(partPath);
}

async function writeChunk(stream: fs.WriteStream, chunk: Uint8Array): Promise<void> {
  if (stream.destroyed || stream.writableEnded) return;
  if (stream.write(chunk)) return;
  await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      stream.off('drain', onDrain);
      stream.off('close', onClose);
      stream.off('error', onError);
    };
    const onDrain = () => {
      cleanup();
      resolve();
    };
    const onClose = () => {
      cleanup();
      resolve();
    };
    const onError = (err: Error) => {
      cleanup();
      reject(err);
    };
    stream.once('drain', onDrain);
    stream.once('close', onClose);
    stream.once('error', onError);
  });
}

async function closeWriteStream(stream: fs.WriteStream): Promise<void> {
  if (stream.destroyed || stream.writableEnded) return;
  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error) => {
      stream.off('error', onError);
      reject(err);
    };
    stream.once('error', onError);
    stream.end(() => {
      stream.off('error', onError);
      resolve();
    });
  });
}

async function runDownloadTask(
  runId: number,
  asset: ReleaseAssetInfo,
  destPath: string,
  partPath: string,
  controller: AbortController,
): Promise<void> {
  const routes = await resolveRoutes('global_first');
  let lastRouteErr: unknown = null;

  try {
    for (const route of routes) {
      if (controller.signal.aborted || runId !== downloadRunId) {
        return;
      }

      let writeStream: fs.WriteStream | null = null;
      let streamWriteErr: Error | null = null;
      try {
        safeRemoveFile(partPath);
        const response = await fetchWithRoute(asset.downloadUrl, route, {
          redirect: 'follow',
          signal: controller.signal,
          timeoutMs: 20 * 60_000,
          headers: {
            Accept: 'application/octet-stream',
            'User-Agent': 'OSU-Manager-Updater/1.0',
          },
        });

        if (!response.ok || !response.body) {
          const code = response.status;
          await response.body?.cancel().catch(() => {});
          throw new Error(`HTTP ${code}`);
        }

        const headerLen = Number(response.headers.get('content-length') || 0);
        const totalBytes = headerLen > 0 ? headerLen : asset.size > 0 ? asset.size : null;

        downloadStatus = {
          ...downloadStatus,
          totalBytes,
          routeUsed: route,
          downloadedBytes: 0,
          progress: 0,
          speedBps: 0,
        };
        emitUpdaterSnapshot();

        writeStream = fs.createWriteStream(partPath);
        activeWriteStream = writeStream;
        writeStream.on('error', (err) => {
          if (!controller.signal.aborted && runId === downloadRunId) {
            streamWriteErr = err;
          }
        });

        const reader = response.body.getReader();

        let downloadedBytes = 0;
        let lastEmitAt = Date.now();
        let speedWindowAt = lastEmitAt;
        let speedWindowBytes = 0;

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || value.byteLength === 0) continue;
          if (controller.signal.aborted || runId !== downloadRunId || streamWriteErr) {
            await reader.cancel().catch(() => {});
            break;
          }

          await writeChunk(writeStream, value);
          if (streamWriteErr) throw streamWriteErr;
          if (controller.signal.aborted || runId !== downloadRunId) {
            await reader.cancel().catch(() => {});
            break;
          }

          downloadedBytes += value.byteLength;
          speedWindowBytes += value.byteLength;

          const now = Date.now();
          const speedElapsedMs = now - speedWindowAt;
          if (speedElapsedMs >= 500) {
            downloadStatus.speedBps = Math.round((speedWindowBytes * 1000) / speedElapsedMs);
            speedWindowAt = now;
            speedWindowBytes = 0;
          }

          downloadStatus.downloadedBytes = downloadedBytes;
          downloadStatus.progress =
            totalBytes && totalBytes > 0
              ? Math.min(99, Math.round((downloadedBytes / totalBytes) * 100))
              : 0;

          if (now - lastEmitAt >= 150) {
            lastEmitAt = now;
            emitUpdaterSnapshot();
          }
        }

        if (streamWriteErr) {
          throw streamWriteErr;
        }

        if (controller.signal.aborted || runId !== downloadRunId) {
          await destroyWriteStreamAndClean(writeStream, partPath);
          writeStream = null;
          return;
        }

        await closeWriteStream(writeStream);
        if (activeWriteStream === writeStream) activeWriteStream = null;
        writeStream = null;

        if (downloadedBytes <= 0) {
          throw new Error(st('下载文件为空', 'Downloaded file is empty'));
        }
        if (totalBytes && totalBytes > 0 && downloadedBytes < totalBytes) {
          throw new Error(
            st(
              `下载不完整 (${downloadedBytes}/${totalBytes} 字节)`,
              `Incomplete download (${downloadedBytes}/${totalBytes} bytes)`,
            ),
          );
        }

        fs.rmSync(destPath, { force: true });
        fs.renameSync(partPath, destPath);
        if (activePartPath === partPath) activePartPath = null;
        if (activeAbortController === controller) activeAbortController = null;

        downloadStatus = {
          ...downloadStatus,
          state: 'completed',
          savePath: destPath,
          downloadedBytes,
          totalBytes: totalBytes ?? downloadedBytes,
          progress: 100,
          speedBps: 0,
          routeUsed: route,
          finishedAt: new Date().toISOString(),
          error: null,
        };
        emitUpdaterSnapshot();
        logInfo('updater', 'Downloaded GitHub update asset', {
          asset: asset.name,
          savePath: destPath,
          bytes: downloadedBytes,
          route,
        });
        return;
      } catch (err) {
        await destroyWriteStreamAndClean(writeStream, partPath);
        writeStream = null;
        if (controller.signal.aborted || runId !== downloadRunId) {
          return;
        }
        lastRouteErr = err;
      }
    }

    if (runId !== downloadRunId) return;
    const message =
      lastRouteErr instanceof Error
        ? lastRouteErr.message
        : st('下载更新包失败', 'Failed to download update package');
    downloadStatus = {
      ...downloadStatus,
      state: 'failed',
      speedBps: 0,
      finishedAt: new Date().toISOString(),
      error: message,
    };
    if (activeAbortController === controller) activeAbortController = null;
    if (activePartPath === partPath) activePartPath = null;
    emitUpdaterSnapshot();
    logError('updater', 'All download routes failed for update asset', {
      asset: asset.name,
      error: message,
    });
  } catch (err) {
    safeRemoveFile(partPath);
    if (runId !== downloadRunId) return;
    const message = err instanceof Error ? err.message : String(err);
    downloadStatus = {
      ...downloadStatus,
      state: 'failed',
      speedBps: 0,
      finishedAt: new Date().toISOString(),
      error: message,
    };
    emitUpdaterSnapshot();
  }
}

export async function startUpdateDownload(assetName?: string): Promise<AppUpdateSnapshot> {
  if (!lastCheckResult) {
    await checkForUpdates();
  }
  const check = lastCheckResult;
  if (!check || check.assets.length === 0) {
    throw new Error(
      st(
        '当前 Release 暂无可直接下载的安装包资源，请打开 GitHub 页面查看',
        'No downloadable asset found on this release; open GitHub Releases to download manually',
      ),
    );
  }

  const chosen =
    (assetName ? check.assets.find((a) => a.name === assetName) : undefined) ??
    (check.recommendedAsset ? check.assets.find((a) => a.name === check.recommendedAsset) : undefined) ??
    check.assets[0];

  if (!chosen) {
    throw new Error(st('未找到指定的更新安装包', 'Requested update asset was not found'));
  }
  if (!isAllowedGitHubDownloadUrl(chosen.downloadUrl)) {
    throw new Error(st('更新包下载地址不在允许的 GitHub 域名内', 'Update download URL is outside allowed GitHub domains'));
  }

  abortActiveDownload();
  downloadRunId += 1;
  const runId = downloadRunId;

  const dir = resolveUpdateDownloadDir();
  const safeName = path.basename(chosen.name).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
  const destPath = path.join(dir, safeName);
  const partPath = `${destPath}.part`;

  const controller = new AbortController();
  activeAbortController = controller;
  activePartPath = partPath;

  downloadStatus = {
    state: 'downloading',
    version: check.latestVersion,
    assetName: chosen.name,
    downloadUrl: chosen.downloadUrl,
    savePath: destPath,
    downloadedBytes: 0,
    totalBytes: chosen.size > 0 ? chosen.size : null,
    progress: 0,
    speedBps: 0,
    routeUsed: null,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    error: null,
  };
  emitUpdaterSnapshot();

  void runDownloadTask(runId, chosen, destPath, partPath, controller);
  return getUpdateSnapshot();
}

export function cancelUpdateDownload(): AppUpdateSnapshot {
  downloadRunId += 1;
  abortActiveDownload();
  if (downloadStatus.state === 'downloading') {
    downloadStatus = {
      ...downloadStatus,
      state: 'cancelled',
      speedBps: 0,
      finishedAt: new Date().toISOString(),
      error: st('已手动取消下载', 'Download cancelled by user'),
    };
    emitUpdaterSnapshot();
  }
  return getUpdateSnapshot();
}

export function openDownloadedUpdate(action: 'reveal' | 'launch'): { ok: boolean; path: string } {
  if (downloadStatus.state !== 'completed' || !downloadStatus.savePath) {
    throw new Error(st('尚未有已完成的更新安装包', 'No completed update package available'));
  }
  const savePath = path.resolve(downloadStatus.savePath);
  if (!fs.existsSync(savePath)) {
    throw new Error(st('已下载的更新文件不存在或已被移动', 'Downloaded update file was moved or deleted'));
  }

  if (action === 'reveal') {
    if (process.platform === 'win32') {
      const child = spawn('explorer.exe', ['/select,', savePath], {
        detached: true,
        stdio: 'ignore',
      });
      child.unref();
    } else {
      const opener = process.platform === 'darwin' ? 'open' : 'xdg-open';
      const child = spawn(opener, [path.dirname(savePath)], {
        detached: true,
        stdio: 'ignore',
      });
      child.unref();
    }
    return { ok: true, path: savePath };
  }

  if (process.platform === 'win32') {
    const child = spawn('cmd.exe', ['/c', 'start', '""', savePath], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
  } else {
    const opener = process.platform === 'darwin' ? 'open' : 'xdg-open';
    const child = spawn(opener, [savePath], {
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
  }
  return { ok: true, path: savePath };
}

export function stopUpdateDownloadOnShutdown(): void {
  downloadRunId += 1;
  abortActiveDownload();
}
