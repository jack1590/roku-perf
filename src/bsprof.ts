import { createWriteStream, mkdirSync, type WriteStream } from 'node:fs';
import { once } from 'node:events';
import path from 'node:path';
import { PerfError } from './errors.js';
import { send, sendStatus } from './http.js';
import { keyUrl, portUrl, type RokuTarget } from './target.js';

/** Port and path from Roku's own BSProfiler tool (`@roku-dwt-packages/roku-client`). */
export const PROFILER_PORT = 8090;
export const PROFILER_PATH = 'bsprof/channel.bsprof-status';

export interface BsprofCaptureOptions {
  target: RokuTarget;
  /** File to write the .bsprof to; parent folders are created. */
  out: string;
  /** Capture length. Omitted: until the channel exits on its own. */
  seconds?: number;
  /**
   * At the end of `seconds`, press Home so the channel exits and the device closes the profile
   * cleanly (it writes CPU totals and the duration last). Default true. False cuts the stream:
   * the last record may be partial and CPU totals are missing.
   */
  exitChannel?: boolean;
  /** After Home, how long to wait for the device to end the stream before cutting it. Default 15000. */
  closeTimeoutMs?: number;
  /** Time to connect and get response headers. Default 10000. */
  connectTimeoutMs?: number;
  signal?: AbortSignal;
}

export interface BsprofCaptureResult {
  path: string;
  bytes: number;
  /** `device`: the channel exited and the device ended the profile (complete file). */
  endedBy: 'device' | 'forced' | 'cut' | 'aborted';
  /** HTTP status of the Home key press, when one was sent. */
  homeStatus?: number;
}

/**
 * Streams a BrightScript Profiler capture from a running dev channel whose manifest has
 * `bsprof_enable=1` and `bsprof_data_dest=network` (see `withBsprof`).
 */
export async function captureBsprof(options: BsprofCaptureOptions): Promise<BsprofCaptureResult> {
  const { target, seconds, exitChannel = true, closeTimeoutMs = 15_000, connectTimeoutMs = 10_000, signal } = options;
  if (seconds !== undefined && !(Number.isFinite(seconds) && seconds > 0 && seconds * 1000 <= MAX_TIMER_MS)) {
    throw new PerfError('bad_option', `seconds must be > 0 and at most ${MAX_TIMER_MS / 1000}, got ${seconds}`);
  }
  for (const [k, v] of Object.entries({ closeTimeoutMs, connectTimeoutMs })) {
    if (!(Number.isFinite(v) && v >= 0 && v <= MAX_TIMER_MS)) throw new PerfError('bad_option', `${k} must be 0..${MAX_TIMER_MS}, got ${v}`);
  }
  if (connectTimeoutMs === 0) throw new PerfError('bad_option', 'connectTimeoutMs must be > 0');
  const out = path.resolve(options.out);

  const url = portUrl(target, PROFILER_PORT, PROFILER_PATH);
  const res = await send(target, url, { timeoutMs: connectTimeoutMs, signal });
  if (res.statusCode !== 200) {
    res.resume();
    throw new PerfError(
      'stream_http',
      `profiler stream answered HTTP ${res.statusCode}. Is a dev channel running with bsprof_enable=1 and bsprof_data_dest=network in its manifest?`,
    );
  }

  // Open the file before reading, so a bad path is a write error and nothing is lost.
  const ws = await openFile(out).catch((e) => { res.destroy(); throw e; });

  let endedBy: BsprofCaptureResult['endedBy'] = 'device';
  let homeStatus: number | undefined;
  let home: Promise<void> | undefined;
  let stopped = false;
  const timers: NodeJS.Timeout[] = [];

  const finished = new Promise<void>((resolve, reject) => {
    let failed: PerfError | undefined;
    ws.on('error', (e) => { failed = new PerfError('write', `cannot write ${out}: ${e.message}`, { cause: e }); res.destroy(); });
    ws.on('close', () => (failed ? reject(failed) : resolve()));
    res.on('end', () => ws.end());
    res.on('close', () => {
      if (res.complete || stopped) return ws.end();
      failed ??= new PerfError('connect', `profiler stream broke after ${ws.bytesWritten} bytes (partial file kept at ${out})`);
      ws.end();
    });
  });
  // Stop reading but keep what was received: unpipe, then end the file so buffered writes land.
  const stop = (why: BsprofCaptureResult['endedBy']) => {
    if (stopped || res.complete) return;
    stopped = true;
    endedBy = why;
    res.unpipe(ws);
    res.destroy();
  };
  res.pipe(ws);

  if (seconds !== undefined) {
    timers.push(setTimeout(() => {
      if (!exitChannel) return stop('cut');
      home = sendStatus(target, keyUrl(target, 'Home'), { method: 'POST', timeoutMs: 5_000 }).then((s) => { homeStatus = s; });
      timers.push(setTimeout(() => stop('forced'), closeTimeoutMs));
    }, seconds * 1000));
  }
  const onAbort = () => stop('aborted');
  if (signal?.aborted) onAbort();
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    await finished;
    await home;
  } finally {
    timers.forEach(clearTimeout);
    signal?.removeEventListener('abort', onAbort);
  }
  return { path: out, bytes: ws.bytesWritten, endedBy, ...(homeStatus === undefined ? {} : { homeStatus }) };
}

async function openFile(out: string): Promise<WriteStream> {
  let ws: WriteStream | undefined;
  try {
    mkdirSync(path.dirname(out), { recursive: true });
    ws = createWriteStream(out);
    await once(ws, 'open');
    return ws;
  } catch (e) {
    ws?.destroy();
    throw new PerfError('write', `cannot write ${out}: ${(e as Error).message}`, { cause: e });
  }
}

/** Largest delay Node's setTimeout honours; above it the timer fires after 1 ms. */
const MAX_TIMER_MS = 2 ** 31 - 1;
