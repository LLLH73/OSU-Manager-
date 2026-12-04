import fs from 'node:fs';
import path from 'node:path';
import { st } from './i18n.js';
import { fetchWithRoute } from './network.js';
import { IpFamilyMode } from './types.js';

export class DownloadStreamError extends Error {
  statusCode?: number;
  noRouteRetry: boolean;
  downloadedBytes: number;
  nonResumable: boolean;

  constructor(
    message: string,
    opts: {
      statusCode?: number;
      noRouteRetry?: boolean;
      downloadedBytes?: number;
      nonResumable?: boolean;
      cause?: unknown;
    } = {},
  ) {
    super(message, opts.cause !== undefined ? { cause: opts.cause } : undefined);
    this.name = 'DownloadStreamError';
    this.statusCode = opts.statusCode;
    this.noRouteRetry = Boolean(opts.noRouteRetry);
    this.downloadedBytes = opts.downloadedBytes ?? 0;
    this.nonResumable = Boolean(opts.nonResumable);
  }
}

export interface ParsedContentRange {
  start: number;
  end: number;
  total: number | null;
}

export function parseContentRange(header: string | null): ParsedContentRange | null {
  if (!header) return null;
  const match = /^\s*bytes\s+(\d+)-(\d+)\/(\d+|\*)\s*$/i.exec(header);
  if (!match) return null;
  const start = Number(match[1]);
  const end = Number(match[2]);
  const total = match[3] === '*' ? null : Number(match[3]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start) {
    return null;
  }
  if (total !== null && (!Number.isSafeInteger(total) || total <= end)) {
    return null;
  }
  return { start, end, total };
}

export function parseUnsatisfiableTotal(header: string | null): number | null {
  if (!header) return null;
  const match = /^\s*bytes\s+\*\/(\d+)\s*$/i.exec(header);
  if (!match) return null;
  const total = Number(match[1]);
  return Number.isSafeInteger(total) && total >= 0 ? total : null;
}

export interface StreamDownloadHeadersInfo {
  totalBytes: number | null;
  responseUrl: string;
  resumed: boolean;
  resumeAttempt: number;
}

export interface StreamDownloadProgressInfo {
  downloadedBytes: number;
  totalBytes: number | null;
  progress: number;
  speedBps: number;
}

export interface StreamDownloadResumeInfo {
  attempt: number;
  maxAttempts: number;
  downloadedBytes: number;
  totalBytes: number | null;
  reason: string;
}

export interface StreamDownloadOptions {
  url: string;
  route: 'direct' | 'proxy';
  partPath: string;
  signal: AbortSignal;
  headers?: Record<string, string>;
  ipFamily?: IpFamilyMode;
  headersTimeoutMs?: number;
  idleTimeoutMs?: number;
  maxResumeAttempts?: number;
  maxTotalResumes?: number;
  progressIntervalMs?: number;
  highWaterMark?: number;
  onHeaders?: (info: StreamDownloadHeadersInfo) => void;
  onProgress?: (info: StreamDownloadProgressInfo) => void;
  onResumeAttempt?: (info: StreamDownloadResumeInfo) => void;
}

export interface StreamDownloadResult {
  downloadedBytes: number;
  totalBytes: number;
  responseUrl: string;
  resumedCount: number;
}

const DEFAULT_HEADERS_TIMEOUT_MS = 25_000;
const DEFAULT_IDLE_TIMEOUT_MS = 35_000;
const DEFAULT_MAX_RESUME_ATTEMPTS = 3;
const DEFAULT_MAX_TOTAL_RESUMES = 12;
const DEFAULT_PROGRESS_INTERVAL_MS = 200;
const DEFAULT_HIGH_WATER_MARK = 262_144;
const PROGRESS_RESET_BYTES = 256 * 1024;

function isZipMagic(buf: Buffer): boolean {
  return buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
}

function isNonResumableHttpStatus(status: number): boolean {
  return (
    status === 400 ||
    status === 401 ||
    status === 403 ||
    status === 404 ||
    status === 410 ||
    status === 416 ||
    status === 429
  );
}

async function writeChunk(stream: fs.WriteStream, chunk: Uint8Array): Promise<void> {
  if (stream.destroyed || stream.writableEnded) {
    throw new Error('WriteStream closed before chunk write');
  }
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

/**
 * Waits for the WriteStream `'close'` event (not merely `'finish'`) so Windows
 * flushes OS buffers and releases the file handle before append/verify/unlink.
 */
async function closeWriteStream(stream: fs.WriteStream | null): Promise<void> {
  if (!stream || stream.closed) return;
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      stream.off('close', onClose);
      stream.off('error', onError);
    };
    const onClose = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };
    const onError = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };
    stream.once('close', onClose);
    stream.once('error', onError);
    if (!stream.destroyed && !stream.writableEnded) {
      stream.end();
    }
  });
}

async function destroyWriteStream(stream: fs.WriteStream | null): Promise<void> {
  if (!stream || stream.closed) return;
  await new Promise<void>((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      stream.off('close', done);
      stream.off('error', done);
      resolve();
    };
    stream.once('close', done);
    stream.once('error', done);
    if (!stream.destroyed) {
      stream.destroy();
    } else if (stream.closed) {
      done();
    }
  });
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0 || signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Downloads `url` via `route` into `partPath` with a headers-only connection timeout,
 * a per-chunk idle/stall watchdog, cross-chunk ZIP magic validation, and same-mirror
 * HTTP `Range` (`206 Partial Content`) resume on transient mid-stream drops.
 */
export async function streamDownloadToPartFile(
  opts: StreamDownloadOptions,
): Promise<StreamDownloadResult> {
  const {
    url,
    route,
    partPath,
    signal,
    headers = {},
    ipFamily,
    headersTimeoutMs = DEFAULT_HEADERS_TIMEOUT_MS,
    idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS,
    maxResumeAttempts = DEFAULT_MAX_RESUME_ATTEMPTS,
    maxTotalResumes = DEFAULT_MAX_TOTAL_RESUMES,
    progressIntervalMs = DEFAULT_PROGRESS_INTERVAL_MS,
    highWaterMark = DEFAULT_HIGH_WATER_MARK,
    onHeaders,
    onProgress,
    onResumeAttempt,
  } = opts;

  await fs.promises.mkdir(path.dirname(partPath), { recursive: true });
  await fs.promises.unlink(partPath).catch(() => {});

  let downloaded = 0;
  let totalBytes: number | null = null;
  let hasContentEncoding = false;
  let checkedMagic = false;
  const magicBuf = Buffer.allocUnsafe(4);
  let magicLen = 0;
  let consecutiveNoProgressResumes = 0;
  let totalResumes = 0;
  let responseUrl = url;

  while (true) {
    if (signal.aborted) {
      await fs.promises.unlink(partPath).catch(() => {});
      throw new Error(st('已取消', 'Cancelled'));
    }

    const isResume = downloaded > 0;
    let segmentBytes = 0;
    let writeStream: fs.WriteStream | null = null;
    let streamWriteErr: Error | null = null;
    let stalledError: Error | null = null;

    const attemptController = new AbortController();
    const onParentAbort = () => attemptController.abort(signal.reason);
    signal.addEventListener('abort', onParentAbort, { once: true });

    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    const clearIdleTimer = () => {
      if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
    };
    const armIdleTimer = () => {
      clearIdleTimer();
      if (idleTimeoutMs <= 0) return;
      idleTimer = setTimeout(() => {
        stalledError = new Error(
          st(
            `下载流超过 ${Math.round(idleTimeoutMs / 1000)} 秒无数据响应`,
            `Download stream stalled for ${Math.round(idleTimeoutMs / 1000)}s without data`,
          ),
        );
        attemptController.abort(stalledError);
      }, idleTimeoutMs);
    };

    try {
      const reqHeaders: Record<string, string> = { ...headers };
      if (isResume) {
        reqHeaders.Range = `bytes=${downloaded}-`;
      }

      const response = await fetchWithRoute(url, route, {
        method: 'GET',
        redirect: 'follow',
        headersTimeoutMs,
        ipFamily,
        signal: attemptController.signal,
        headers: reqHeaders,
      });

      if (response.url) {
        responseUrl = response.url;
      }

      if (isResume && response.status === 416) {
        const unsatTotal = parseUnsatisfiableTotal(response.headers.get('content-range'));
        await response.body?.cancel().catch(() => {});
        if (
          checkedMagic &&
          downloaded > 0 &&
          ((totalBytes !== null && downloaded >= totalBytes) ||
            (unsatTotal !== null && downloaded >= unsatTotal))
        ) {
          const finalTotal = totalBytes ?? downloaded;
          onProgress?.({
            downloadedBytes: downloaded,
            totalBytes: finalTotal,
            progress: 100,
            speedBps: 0,
          });
          return {
            downloadedBytes: downloaded,
            totalBytes: finalTotal,
            responseUrl,
            resumedCount: totalResumes,
          };
        }
        throw new DownloadStreamError('HTTP 416', {
          statusCode: 416,
          downloadedBytes: downloaded,
          nonResumable: true,
        });
      }

      if (isResume && response.status === 200) {
        await response.body?.cancel().catch(() => {});
        throw new DownloadStreamError(
          st('镜像不支持断点续传', 'Mirror ignored Range header'),
          {
            statusCode: 200,
            downloadedBytes: downloaded,
            nonResumable: true,
          },
        );
      }

      if (!response.ok || !response.body) {
        const status = response.status;
        await response.body?.cancel().catch(() => {});
        throw new DownloadStreamError(`HTTP ${status}`, {
          statusCode: status,
          noRouteRetry: status === 404 || status === 410,
          downloadedBytes: downloaded,
          nonResumable: isNonResumableHttpStatus(status),
        });
      }

      const ct = (response.headers.get('content-type') || '').toLowerCase();
      if (ct.includes('text/html') || ct.includes('application/json')) {
        await response.body.cancel().catch(() => {});
        throw new DownloadStreamError(
          st(`镜像返回非谱面类型 (${ct})`, `Mirror returned non-beatmap content (${ct})`),
          {
            downloadedBytes: downloaded,
            nonResumable: true,
          },
        );
      }

      if (isResume) {
        if (response.status !== 206) {
          await response.body.cancel().catch(() => {});
          throw new DownloadStreamError(`HTTP ${response.status}`, {
            statusCode: response.status,
            downloadedBytes: downloaded,
            nonResumable: true,
          });
        }
        if (response.headers.get('content-encoding')) {
          await response.body.cancel().catch(() => {});
          throw new DownloadStreamError(
            st('续传响应包含压缩编码，无法拼接文件', 'Resumed response uses Content-Encoding'),
            {
              downloadedBytes: downloaded,
              nonResumable: true,
            },
          );
        }
        const parsedRange = parseContentRange(response.headers.get('content-range'));
        if (
          !parsedRange ||
          parsedRange.start !== downloaded ||
          (totalBytes !== null && parsedRange.total !== null && parsedRange.total !== totalBytes)
        ) {
          await response.body.cancel().catch(() => {});
          throw new DownloadStreamError(
            st('镜像返回的 Content-Range 无效或与本地进度不匹配', 'Invalid or mismatched Content-Range from mirror'),
            {
              downloadedBytes: downloaded,
              nonResumable: true,
            },
          );
        }
        if (totalBytes === null && parsedRange.total !== null) {
          totalBytes = parsedRange.total;
        }
      } else {
        hasContentEncoding = Boolean(response.headers.get('content-encoding'));
        const totalHeader = Number(response.headers.get('content-length') || 0);
        totalBytes = !hasContentEncoding && Number.isFinite(totalHeader) && totalHeader > 0 ? totalHeader : null;
      }

      onHeaders?.({
        totalBytes,
        responseUrl,
        resumed: isResume,
        resumeAttempt: totalResumes,
      });

      writeStream = fs.createWriteStream(partPath, {
        flags: isResume ? 'a' : 'w',
        highWaterMark,
      });
      writeStream.on('error', (err) => {
        if (!streamWriteErr) streamWriteErr = err;
      });

      const reader = response.body.getReader();
      let lastTickAt = Date.now();
      let bytesSinceTick = 0;

      armIdleTimer();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || value.byteLength === 0) continue;

          armIdleTimer();

          if (!checkedMagic) {
            const needed = 4 - magicLen;
            const take = Math.min(needed, value.byteLength);
            Buffer.from(value.buffer, value.byteOffset, take).copy(magicBuf, magicLen);
            magicLen += take;
            if (magicLen === 4) {
              checkedMagic = true;
              if (!isZipMagic(magicBuf)) {
                throw new DownloadStreamError(
                  st(
                    '下载流首字节非 ZIP/.osz 格式，切换备用镜像',
                    'Stream header is not a valid ZIP/.osz archive, switching mirror',
                  ),
                  {
                    downloadedBytes: 0,
                    nonResumable: true,
                  },
                );
              }
            }
          }

          if (streamWriteErr) {
            throw streamWriteErr;
          }
          await writeChunk(writeStream, value);
          if (streamWriteErr) {
            throw streamWriteErr;
          }

          downloaded += value.byteLength;
          segmentBytes += value.byteLength;
          bytesSinceTick += value.byteLength;

          const now = Date.now();
          if (now - lastTickAt >= progressIntervalMs) {
            const elapsedSec = (now - lastTickAt) / 1000;
            const speedBps = Math.round(bytesSinceTick / Math.max(0.05, elapsedSec));
            const progress = totalBytes
              ? Math.min(99, Math.round((downloaded / totalBytes) * 100))
              : 50;
            onProgress?.({
              downloadedBytes: downloaded,
              totalBytes,
              progress,
              speedBps,
            });
            lastTickAt = now;
            bytesSinceTick = 0;
          }
        }
      } finally {
        clearIdleTimer();
        await reader.cancel().catch(() => {});
      }

      if (signal.aborted) {
        throw new Error(st('已取消', 'Cancelled'));
      }
      if (stalledError) {
        throw stalledError;
      }
      if (streamWriteErr) {
        throw streamWriteErr;
      }

      await closeWriteStream(writeStream);
      writeStream = null;

      if (!hasContentEncoding && totalBytes !== null && totalBytes > 0 && downloaded < totalBytes) {
        throw new DownloadStreamError(
          st(
            `下载流提前中断 (${downloaded}/${totalBytes} 字节)`,
            `Stream ended prematurely (${downloaded}/${totalBytes} bytes)`,
          ),
          { downloadedBytes: downloaded },
        );
      }

      if (downloaded <= 0) {
        throw new DownloadStreamError(
          st('下载响应体为空', 'Downloaded response body is empty'),
          { downloadedBytes: 0, nonResumable: true },
        );
      }

      if (!checkedMagic) {
        throw new DownloadStreamError(
          st(
            '下载流首字节非 ZIP/.osz 格式，切换备用镜像',
            'Stream header is not a valid ZIP/.osz archive, switching mirror',
          ),
          { downloadedBytes: downloaded, nonResumable: true },
        );
      }

      const finalTotal = totalBytes || downloaded;
      onProgress?.({
        downloadedBytes: downloaded,
        totalBytes: finalTotal,
        progress: 100,
        speedBps: 0,
      });

      return {
        downloadedBytes: downloaded,
        totalBytes: finalTotal,
        responseUrl,
        resumedCount: totalResumes,
      };
    } catch (err) {
      clearIdleTimer();

      const parentAborted = signal.aborted;
      const nonResumable = err instanceof DownloadStreamError && err.nonResumable;
      const effectiveErr =
        parentAborted
          ? new Error(st('已取消', 'Cancelled'))
          : stalledError || (err instanceof Error ? err : new Error(String(err)));

      if (parentAborted || streamWriteErr || nonResumable || !checkedMagic || downloaded <= 0) {
        await destroyWriteStream(writeStream).catch(() => {});
        writeStream = null;
        await fs.promises.unlink(partPath).catch(() => {});
        throw effectiveErr;
      }

      try {
        await closeWriteStream(writeStream);
        writeStream = null;
      } catch {
        await destroyWriteStream(writeStream).catch(() => {});
        writeStream = null;
        await fs.promises.unlink(partPath).catch(() => {});
        throw effectiveErr;
      }

      let diskSize = -1;
      try {
        const stat = await fs.promises.stat(partPath);
        diskSize = stat.size;
      } catch {
        diskSize = -1;
      }

      if (signal.aborted) {
        await fs.promises.unlink(partPath).catch(() => {});
        throw new Error(st('已取消', 'Cancelled'));
      }

      const nextNoProgressCount =
        segmentBytes >= PROGRESS_RESET_BYTES ? 0 : consecutiveNoProgressResumes + 1;
      const canResume =
        !hasContentEncoding &&
        diskSize === downloaded &&
        totalResumes < maxTotalResumes &&
        nextNoProgressCount <= maxResumeAttempts;

      if (!canResume) {
        await fs.promises.unlink(partPath).catch(() => {});
        throw effectiveErr;
      }

      consecutiveNoProgressResumes = nextNoProgressCount;
      totalResumes += 1;
      onResumeAttempt?.({
        attempt: totalResumes,
        maxAttempts: maxTotalResumes,
        downloadedBytes: downloaded,
        totalBytes,
        reason: effectiveErr.message,
      });

      const backoffMs = Math.min(3000, 800 * Math.max(1, consecutiveNoProgressResumes));
      await sleepAbortable(backoffMs, signal);
      if (signal.aborted) {
        await fs.promises.unlink(partPath).catch(() => {});
        throw new Error(st('已取消', 'Cancelled'));
      }
    } finally {
      clearIdleTimer();
      signal.removeEventListener('abort', onParentAbort);
    }
  }
}
