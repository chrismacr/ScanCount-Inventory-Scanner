import express from 'express';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { promisify } from 'util';
import { fileURLToPath } from 'url';

const gzipAsync = promisify(zlib.gzip);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function extractDriveConfirmUrlFromHtml(html: string, fallbackId: string): string | null {
  const inputParams = new URLSearchParams();
  const inputRegex = /<input\b[^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = inputRegex.exec(html)) !== null) {
    const tag = match[0];
    // Support both quoted (name="uuid") and unquoted (name=uuid) HTML attributes from Google's minifier
    const nameMatch = tag.match(/\bname=(?:["']([^"']+)["']|([^\s>"']+))/i);
    const valMatch = tag.match(/\bvalue=(?:["']([^"']*)["']|([^\s>"']*))/i);
    const name = nameMatch ? nameMatch[1] || nameMatch[2] : '';
    const val = valMatch ? valMatch[1] ?? valMatch[2] ?? '' : '';
    if (name) {
      inputParams.set(name, val);
    }
  }

  if (!inputParams.get('uuid')) {
    const uuidMatch = html.match(
      /(?:\bname=(?:["']?uuid["']?)[^>]*\bvalue=(?:["']?([a-zA-Z0-9_-]{6,})["']?)|[?&]uuid=([a-zA-Z0-9_-]{6,}))/i
    );
    const foundUuid = uuidMatch ? uuidMatch[1] || uuidMatch[2] : '';
    if (foundUuid) {
      inputParams.set('uuid', foundUuid);
    }
  }

  if (inputParams.get('uuid') || inputParams.get('confirm')) {
    if (!inputParams.get('id')) inputParams.set('id', fallbackId);
    if (!inputParams.get('export')) inputParams.set('export', 'download');
    if (!inputParams.get('confirm')) inputParams.set('confirm', 't');

    const actionMatch = html.match(/<form\b[^>]*\baction=(?:["']([^"']+)["']|([^\s>"']+))/i);
    const rawAction = actionMatch ? actionMatch[1] || actionMatch[2] : '';
    const baseUrl = rawAction
      ? rawAction.replace(/&amp;/g, '&')
      : 'https://drive.usercontent.google.com/download';
    const sep = baseUrl.includes('?') ? '&' : '?';
    return `${baseUrl}${sep}${inputParams.toString()}`;
  }

  const ucHrefMatch = html.match(
    /href=(?:["'](\/uc\?export=download[^"']+)["']|(\/uc\?export=download[^\s>"']+))/i
  );
  const ucPath = ucHrefMatch ? ucHrefMatch[1] || ucHrefMatch[2] : '';
  if (ucPath) {
    return `https://drive.google.com${ucPath.replace(/&amp;/g, '&')}`;
  }

  return null;
}

export function isHtmlBuffer(buf: Uint8Array): boolean {
  if (buf.byteLength < 12) return false;
  const head = new TextDecoder('utf-8', { fatal: false })
    .decode(buf.subarray(0, Math.min(1024, buf.byteLength)))
    .trim()
    .toLowerCase();
  return (
    head.startsWith('<!doctype') ||
    head.startsWith('<html') ||
    head.startsWith('<head') ||
    head.startsWith('<meta') ||
    head.startsWith('<script') ||
    head.startsWith('<!--') ||
    head.includes('<title>google drive') ||
    head.includes('<title>error') ||
    head.includes('download-form') ||
    head.includes('uc-download-link')
  );
}

export function isRestrictedDriveHtml(lowerHtml: string): boolean {
  return (
    lowerHtml.includes('<title>google drive: sign-in') ||
    lowerHtml.includes('<title>sign in - google accounts') ||
    lowerHtml.includes('you need access') ||
    lowerHtml.includes('request access') ||
    lowerHtml.includes('sign in to continue to google drive')
  );
}

interface DbfHeaderLayout {
  recordCount: number;
  startRecordOffset: number;
  recordLength: number;
}

function parseDbfHeaderLayout(uint8: Uint8Array): DbfHeaderLayout | null {
  if (uint8.byteLength < 64) return null;
  try {
    const view = new DataView(uint8.buffer, uint8.byteOffset, uint8.byteLength);
    const recordCount = view.getUint32(4, true);
    const headerLength = view.getUint16(8, true);
    const recordLength = view.getUint16(10, true);

    if (
      headerLength < 32 ||
      headerLength >= uint8.byteLength ||
      recordLength < 4 ||
      recordLength > 65535
    ) {
      return null;
    }

    let startRecordOffset = headerLength;
    if (
      startRecordOffset < uint8.byteLength &&
      uint8[startRecordOffset] !== 0x20 &&
      uint8[startRecordOffset] !== 0x2a
    ) {
      if (
        startRecordOffset + 1 < uint8.byteLength &&
        (uint8[startRecordOffset + 1] === 0x20 || uint8[startRecordOffset + 1] === 0x2a)
      ) {
        startRecordOffset = headerLength + 1;
      } else if (
        startRecordOffset > 32 &&
        (uint8[startRecordOffset - 1] === 0x20 || uint8[startRecordOffset - 1] === 0x2a)
      ) {
        startRecordOffset = headerLength - 1;
      }
    }

    return { recordCount, startRecordOffset, recordLength };
  } catch {
    return null;
  }
}

function assembleTrimmedDbf(
  headerBytes: Uint8Array,
  startRecordOffset: number,
  tailBytes: Uint8Array,
  recordLength: number
): Uint8Array {
  const actualRecords = recordLength > 0 ? Math.floor(tailBytes.byteLength / recordLength) : 0;
  const usableTailBytes = actualRecords * recordLength;
  const trimmed = new Uint8Array(startRecordOffset + usableTailBytes + 1);
  trimmed.set(headerBytes.subarray(0, startRecordOffset), 0);
  trimmed.set(tailBytes.subarray(0, usableTailBytes), startRecordOffset);
  trimmed[startRecordOffset + usableTailBytes] = 0x1a;

  const view = new DataView(trimmed.buffer, trimmed.byteOffset, trimmed.byteLength);
  view.setUint32(4, actualRecords, true);
  view.setUint16(8, startRecordOffset, true);
  return trimmed;
}

/**
 * Reads a streaming 200 OK response using a fixed-size circular ring buffer
 * so even a 300 MB INVOICE.DBF stream stays within a safe memory budget.
 */
async function readResponseStreamWithDbfRingBuffer(
  res: Response,
  maxKeepRecords: number = 45000,
  maxRawTailBytes: number = 48 * 1024 * 1024
): Promise<Uint8Array> {
  if (!res.body) {
    return new Uint8Array(await res.arrayBuffer());
  }
  const reader = res.body.getReader();
  const initialChunks: Uint8Array[] = [];
  let initialLen = 0;

  while (initialLen < 65536) {
    const { done, value } = await reader.read();
    if (done || !value) break;
    initialChunks.push(value);
    initialLen += value.byteLength;
  }

  const headBuf = new Uint8Array(initialLen);
  let pos = 0;
  for (const c of initialChunks) {
    headBuf.set(c, pos);
    pos += c.byteLength;
  }

  if (initialLen < 65536) {
    return headBuf;
  }

  if (isHtmlBuffer(headBuf)) {
    const restChunks: Uint8Array[] = [headBuf];
    let totalHtml = headBuf.byteLength;
    while (totalHtml < 131072) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      restChunks.push(value);
      totalHtml += value.byteLength;
    }
    await reader.cancel().catch(() => {});
    const fullHtml = new Uint8Array(totalHtml);
    let offset = 0;
    for (const c of restChunks) {
      fullHtml.set(c, offset);
      offset += c.byteLength;
    }
    return fullHtml;
  }

  const layout = parseDbfHeaderLayout(headBuf);
  if (!layout) {
    // Non-DBF file (e.g. CSV) — read up to 28 MB max
    const chunks: Uint8Array[] = [headBuf];
    let total = headBuf.byteLength;
    while (total < 28 * 1024 * 1024) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      chunks.push(value);
      total += value.byteLength;
    }
    await reader.cancel().catch(() => {});
    const out = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      out.set(c, offset);
      offset += c.byteLength;
    }
    return out;
  }

  const { startRecordOffset, recordLength } = layout;
  const effectiveKeepRecords = Math.max(
    1,
    Math.min(maxKeepRecords, Math.floor(maxRawTailBytes / recordLength))
  );
  const ringCapacity = effectiveKeepRecords * recordLength;
  const ring = new Uint8Array(ringCapacity);
  let ringWritePos = 0;
  let totalRecordBytesSeen = 0;

  const pushToRing = (chunk: Uint8Array) => {
    let offset = 0;
    let remaining = chunk.byteLength;
    while (remaining > 0) {
      const copyLen = Math.min(remaining, ringCapacity - ringWritePos);
      ring.set(chunk.subarray(offset, offset + copyLen), ringWritePos);
      ringWritePos = (ringWritePos + copyLen) % ringCapacity;
      offset += copyLen;
      remaining -= copyLen;
      totalRecordBytesSeen += copyLen;
    }
  };

  if (headBuf.byteLength > startRecordOffset) {
    pushToRing(headBuf.subarray(startRecordOffset));
  }

  while (true) {
    const { done, value } = await reader.read();
    if (done || !value) break;
    pushToRing(value);
  }

  const validRecordBytes = Math.floor(totalRecordBytesSeen / recordLength) * recordLength;
  const excessBytes = totalRecordBytesSeen - validRecordBytes;

  if (totalRecordBytesSeen <= ringCapacity) {
    return assembleTrimmedDbf(
      headBuf,
      startRecordOffset,
      ring.subarray(0, validRecordBytes),
      recordLength
    );
  }

  // If excessBytes > 0 (e.g. trailing 0x1A EOF byte), it overwrote the first `excessBytes` of the oldest record in the ring.
  // Skip that 1 partially-overwritten oldest record so every kept record is 100% intact and aligned.
  const dropOneOldest = excessBytes > 0 && effectiveKeepRecords > 1;
  const keptByteLen = dropOneOldest ? ringCapacity - recordLength : ringCapacity;
  const tailStartInRing =
    (ringWritePos - excessBytes + (dropOneOldest ? recordLength : 0) + ringCapacity * 2) %
    ringCapacity;
  const unwrapped = new Uint8Array(keptByteLen);
  const firstPart = Math.min(keptByteLen, ringCapacity - tailStartInRing);
  unwrapped.set(ring.subarray(tailStartInRing, tailStartInRing + firstPart), 0);
  if (firstPart < keptByteLen) {
    unwrapped.set(ring.subarray(0, keptByteLen - firstPart), firstPart);
  }

  return assembleTrimmedDbf(headBuf, startRecordOffset, unwrapped, recordLength);
}

async function fetchByteRangeWithRedirects(
  initialUrl: string,
  ua: string,
  cookieJar: Map<string, string>,
  rangeSpec: string
): Promise<Uint8Array | null> {
  let currentUrl = initialUrl;
  for (let hop = 0; hop < 8; hop++) {
    const headers: Record<string, string> = {
      'User-Agent': ua,
      Accept: '*/*',
      Range: rangeSpec,
    };
    if (cookieJar.size > 0) {
      headers['Cookie'] = Array.from(cookieJar.entries())
        .map(([k, v]) => `${k}=${v}`)
        .join('; ');
    }
    const res = await fetch(currentUrl, {
      method: 'GET',
      redirect: 'manual',
      headers,
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (loc) {
        currentUrl = new URL(loc, currentUrl).toString();
        continue;
      }
      return null;
    }
    // Only accept 206 Partial Content for non-zero byte ranges, and reject HTML pages
    if (res.status === 206 || (res.status === 200 && rangeSpec.startsWith('bytes=0-'))) {
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (!isHtmlBuffer(bytes)) {
        return bytes;
      }
    }
    return null;
  }
  return null;
}

export async function fetchDriveSmartDbfOrFile(
  initialUrl: string,
  ua: string,
  cookieJar: Map<string, string>,
  maxKeepRecords: number = 45000,
  isSheet: boolean = false,
  maxRawTailBytes: number = 48 * 1024 * 1024
): Promise<{ status: number; ok: boolean; buf: Uint8Array }> {
  let currentUrl = initialUrl;
  let disableInitialRange = false;
  for (let hop = 0; hop < 10; hop++) {
    const headers: Record<string, string> = {
      'User-Agent': ua,
      Accept: '*/*',
    };
    if (!isSheet && !disableInitialRange) {
      // Request only the first 64 KB first so 300 MB INVOICE.DBF files don't transfer 300 MB!
      headers['Range'] = 'bytes=0-65535';
    }
    if (cookieJar.size > 0) {
      headers['Cookie'] = Array.from(cookieJar.entries())
        .map(([k, v]) => `${k}=${v}`)
        .join('; ');
    }

    const res = await fetch(currentUrl, {
      method: 'GET',
      redirect: 'manual',
      headers,
    });

    const rawSetCookies: string[] =
      typeof (res.headers as any).getSetCookie === 'function'
        ? (res.headers as any).getSetCookie()
        : res.headers.get('set-cookie')
        ? [res.headers.get('set-cookie')!]
        : [];

    for (const sc of rawSetCookies) {
      const firstPart = sc.split(';')[0]?.trim() || '';
      const eqIdx = firstPart.indexOf('=');
      if (eqIdx > 0) {
        cookieJar.set(firstPart.slice(0, eqIdx).trim(), firstPart.slice(eqIdx + 1).trim());
      }
    }

    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (loc) {
        currentUrl = new URL(loc, currentUrl).toString();
        continue;
      }
    }

    if (res.status === 206 && !isSheet && !disableInitialRange) {
      const contentRange = res.headers.get('content-range') || '';
      const headBuf = new Uint8Array(await res.arrayBuffer());

      if (isHtmlBuffer(headBuf)) {
        return { status: 200, ok: true, buf: headBuf };
      }

      const sizeMatch = contentRange.match(/\/(\d+)/);
      const totalFileSize = sizeMatch ? parseInt(sizeMatch[1], 10) : -1;
      const layout = parseDbfHeaderLayout(headBuf);

      if (layout && totalFileSize > layout.startRecordOffset) {
        const physicalMax = Math.floor(
          (totalFileSize - layout.startRecordOffset) / layout.recordLength
        );
        const effectiveKeepRecords = Math.max(
          1,
          Math.min(maxKeepRecords, Math.floor(maxRawTailBytes / layout.recordLength))
        );

        // Always slice from the TAIL whenever record count OR byte size exceeds our budget
        // so we NEVER head-truncate and drop the newest sales at the end of the DBF!
        if (physicalMax > effectiveKeepRecords) {
          const fetchTailFromEndRecord = async (endRecordCount: number): Promise<Uint8Array | null> => {
            const keepCount = Math.min(effectiveKeepRecords, endRecordCount);
            const skipRecords = Math.max(0, endRecordCount - keepCount);
            const tailStart = layout.startRecordOffset + skipRecords * layout.recordLength;
            const tailLen = keepCount * layout.recordLength;
            const tailEnd = tailStart + tailLen - 1;
            const buf = await fetchByteRangeWithRedirects(
              currentUrl,
              ua,
              cookieJar,
              `bytes=${tailStart}-${tailEnd}`
            );
            return buf && buf.byteLength >= layout.recordLength
              ? buf.subarray(0, Math.min(buf.byteLength, tailLen))
              : null;
          };

          let tailSlice = await fetchTailFromEndRecord(physicalMax);
          // Guard against zero-filled trailing slack space beyond header recordCount
          if (
            tailSlice &&
            layout.recordCount > 0 &&
            layout.recordCount < physicalMax &&
            tailSlice.byteLength >= layout.recordLength
          ) {
            const lastRecOffset =
              Math.floor(tailSlice.byteLength / layout.recordLength - 1) * layout.recordLength;
            const lastFlag = tailSlice[lastRecOffset];
            if (lastFlag !== 0x20 && lastFlag !== 0x2a) {
              const headerBasedTail = await fetchTailFromEndRecord(layout.recordCount);
              if (headerBasedTail) {
                tailSlice = headerBasedTail;
              }
            }
          }

          if (tailSlice && tailSlice.byteLength >= layout.recordLength) {
            const trimmed = assembleTrimmedDbf(
              headBuf,
              layout.startRecordOffset,
              tailSlice,
              layout.recordLength
            );
            return { status: 200, ok: true, buf: trimmed };
          }
        }
      }

      if (totalFileSize > 0 && totalFileSize <= headBuf.byteLength) {
        return { status: 200, ok: true, buf: headBuf };
      }

      const endByte =
        totalFileSize > 0
          ? Math.min(totalFileSize - 1, maxRawTailBytes)
          : maxRawTailBytes;
      const restBuf = await fetchByteRangeWithRedirects(
        currentUrl,
        ua,
        cookieJar,
        `bytes=${headBuf.byteLength}-${endByte}`
      );
      if (restBuf) {
        const combined = new Uint8Array(headBuf.byteLength + restBuf.byteLength);
        combined.set(headBuf, 0);
        combined.set(restBuf, headBuf.byteLength);
        return { status: 200, ok: true, buf: combined };
      }

      // If the second Range request was rejected by a single-use URL, retry as a full stream through our ring buffer
      disableInitialRange = true;
      currentUrl = initialUrl;
      continue;
    }

    const buf = await readResponseStreamWithDbfRingBuffer(res, maxKeepRecords, maxRawTailBytes);
    return { status: res.status, ok: res.ok, buf };
  }
  return { status: 508, ok: false, buf: new Uint8Array(0) };
}

export async function handleGdriveDownloadRequest(req: any, res: any): Promise<void> {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }

  try {
    const reqUrl = new URL(req.originalUrl || req.url || '', 'http://localhost');
    const fileId = (reqUrl.searchParams.get('id') || '').trim();
    const isSheet = reqUrl.searchParams.get('sheet') === '1';
    const maxRowsParam = parseInt(reqUrl.searchParams.get('maxRows') || '45000', 10);
    const maxKeepRecords = !isNaN(maxRowsParam) && maxRowsParam > 0 ? maxRowsParam : 45000;

    if (!fileId) {
      res.statusCode = 400;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: 'Missing fileId parameter' }));
      return;
    }

    const ua =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

    const candidateUrls = isSheet
      ? [`https://docs.google.com/spreadsheets/d/${encodeURIComponent(fileId)}/export?format=csv`]
      : [
          `https://drive.usercontent.google.com/download?id=${encodeURIComponent(fileId)}&export=download&confirm=t`,
          `https://drive.google.com/uc?export=download&id=${encodeURIComponent(fileId)}&confirm=t`,
        ];

    const acceptEncoding = String(req.headers?.['accept-encoding'] || '').toLowerCase();
    const clientAcceptsGzip = acceptEncoding.includes('gzip');
    // Cloud Run HTTP/1.1 has a 32 MiB wire response limit.
    // With gzip, a 48 MB DBF (~80% ASCII spaces) compresses to ~4–6 MB; without gzip, cap raw bytes at 24 MB.
    const maxRawTailBytes = clientAcceptsGzip ? 48 * 1024 * 1024 : 24 * 1024 * 1024;

    const sendBinaryBuffer = async (rawBuf: Uint8Array) => {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Vary', 'Accept-Encoding');
      if (clientAcceptsGzip && rawBuf.byteLength > 2048) {
        const compressed = await gzipAsync(Buffer.from(rawBuf.buffer, rawBuf.byteOffset, rawBuf.byteLength), {
          level: 1,
        });
        res.setHeader('Content-Encoding', 'gzip');
        res.end(compressed);
        return;
      }
      res.end(Buffer.from(rawBuf.buffer, rawBuf.byteOffset, rawBuf.byteLength));
    };

    let sawSignInHtml = false;
    const cookieJar = new Map<string, string>();

    for (const startUrl of candidateUrls) {
      const r1 = await fetchDriveSmartDbfOrFile(
        startUrl,
        ua,
        cookieJar,
        maxKeepRecords,
        isSheet,
        maxRawTailBytes
      );

      if (r1.ok && r1.buf.byteLength >= 16 && !isHtmlBuffer(r1.buf)) {
        await sendBinaryBuffer(r1.buf);
        return;
      }

      if (r1.buf.byteLength > 0 && isHtmlBuffer(r1.buf)) {
        const htmlStr = new TextDecoder('utf-8', { fatal: false }).decode(r1.buf);
        const lowerHtml = htmlStr.toLowerCase();

        if (isRestrictedDriveHtml(lowerHtml)) {
          sawSignInHtml = true;
        }

        const confirmedUrl = extractDriveConfirmUrlFromHtml(htmlStr, fileId);
        if (confirmedUrl) {
          const r2 = await fetchDriveSmartDbfOrFile(
            confirmedUrl,
            ua,
            cookieJar,
            maxKeepRecords,
            isSheet,
            maxRawTailBytes
          );
          if (r2.ok && r2.buf.byteLength >= 16 && !isHtmlBuffer(r2.buf)) {
            await sendBinaryBuffer(r2.buf);
            return;
          }
        }
      }
    }

    res.statusCode = sawSignInHtml ? 403 : 502;
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        error: sawSignInHtml ? 'restricted' : 'download_failed',
      })
    );
  } catch (err: any) {
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: err?.message || 'proxy_error' }));
  }
}

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  // Mount Google Drive binary .DBF downloader route for both dev and production deployments
  app.use('/api/gdrive-download', (req, res) => {
    void handleGdriveDownloadRequest(req, res);
  });

  const distPath = path.resolve(__dirname, 'dist');
  const isDev = process.env.NODE_ENV !== 'production';

  if (isDev) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(distPath));
    app.use((_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`ScanCount server listening on http://0.0.0.0:${PORT}`);
  });
}

// Only start listening if server.ts is executed as the main entry point, and guard against duplicate execution
const GLOBAL_SERVER_KEY = '__SCANCOUNT_EXPRESS_SERVER_STARTED__';
if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === __filename &&
  !(globalThis as Record<string, unknown>)[GLOBAL_SERVER_KEY]
) {
  (globalThis as Record<string, unknown>)[GLOBAL_SERVER_KEY] = true;
  void startServer();
}


