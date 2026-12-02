import { createWriteStream, mkdirSync } from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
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
  if (seconds !== undefined && !(seconds > 0)) throw new PerfError('bad_option', `seconds must be > 0, got ${seconds}`);
  const out = path.resolve(options.out);

  const url = portUrl(target, PROFILER_PORT, PROFILER_PATH);
  const res = await send(target, url, { timeoutMs: connectTimeoutMs });
  if (res.statusCode !== 200) {
    res.resume();
    throw new PerfError(
      'stream_http',
      `profiler stream answered HTTP ${res.statusCode}. Is a dev channel running with bsprof_enable=1 and bsprof_data_dest=network in its manifest?`,
    );
  }

  mkdirSync(path.dirname(out), { recursive: true });
  let bytes = 0;
  res.on('data', (c: Buffer) => { bytes += c.length; });

  let endedBy: BsprofCaptureResult['endedBy'] = 'device';
  let homeStatus: number | undefined;
  const timers: NodeJS.Timeout[] = [];
  const stop = (why: BsprofCaptureResult['endedBy']) => { endedBy = why; res.destroy(); };

  if (seconds !== undefined) {
    timers.push(setTimeout(async () => {
      if (!exitChannel) return stop('cut');
      homeStatus = await sendStatus(target, keyUrl(target, 'Home'), { method: 'POST', timeoutMs: 5_000 });
      if (!res.complete && !res.destroyed) timers.push(setTimeout(() => stop('forced'), closeTimeoutMs));
    }, seconds * 1000));
  }
  const onAbort = () => stop('aborted');
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    await pipeline(res, createWriteStream(out));
  } catch (e) {
    // Our own stop() surfaces here as a premature close; anything else broke the stream.
    if (endedBy === 'device') {
      throw new PerfError('connect', `profiler stream broke after ${bytes} bytes (partial file kept at ${out})`, { cause: e });
    }
  } finally {
    timers.forEach(clearTimeout);
    signal?.removeEventListener('abort', onAbort);
  }
  return { path: out, bytes, endedBy, ...(homeStatus === undefined ? {} : { homeStatus }) };
}
