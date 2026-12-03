import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync, statSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { assertTokenUrl } from 'roku-rce';
import { PerfError } from './errors.js';
import { isRce, type RokuTarget } from './target.js';

/** Panel ids accepted by `roku-resource-monitor --headless --panels`. */
export const RRM_PANELS = [
  'memory',
  'graphics_memory',
  'cpu',
  'scenegraph_nodes',
  'frame_rate',
  'registry_usage',
  'sgrendezvous',
  'object_byte_count',
] as const;
export type RrmPanel = (typeof RRM_PANELS)[number];

export interface RrmOptions {
  target: RokuTarget;
  /** Session JSON file to write (must end in .json). */
  outFile: string;
  /** Channel id or alias. Default `dev`. */
  channelId?: string;
  /** Default: all panels. */
  panels?: RrmPanel[];
  /** 1..10 seconds. Default 1. */
  pollingIntervalSec?: number;
}

export interface RrmCaptureOptions extends RrmOptions {
  /** Requested capture length. The run lasts until the next session flush after it (RRM flushes every 60 s). */
  seconds: number;
  /** Executable plus leading args, run as given. Default: `resourceMonitorCommand(findResourceMonitor())`. */
  command?: string[];
  /** How long to wait for a flush after `seconds`. Default 75000 (one 60 s backup cycle plus margin). */
  flushTimeoutMs?: number;
  /** Aborts the capture: the app is killed and the call rejects with `PerfError('aborted')`. */
  signal?: AbortSignal;
}

export interface RrmCaptureResult {
  path: string;
  bytes: number;
  /** True when a flush landed after `seconds`; false means the file holds an earlier flush. */
  flushed: boolean;
}

/** Command-line and environment for a headless Resource Monitor run. The RCE token goes in the environment only. */
export function rrmArgs(options: RrmOptions): { args: string[]; env: Record<string, string> } {
  const { target, outFile, channelId = 'dev', panels, pollingIntervalSec = 1 } = options;
  if (!outFile.toLowerCase().endsWith('.json')) throw new PerfError('bad_option', `outFile must end in .json: ${outFile}`);
  if (!(Number.isInteger(pollingIntervalSec) && pollingIntervalSec >= 1 && pollingIntervalSec <= 10)) {
    throw new PerfError('bad_option', `pollingIntervalSec must be an integer 1..10, got ${pollingIntervalSec}`);
  }
  const unknown = (panels ?? []).filter((p) => !(RRM_PANELS as readonly string[]).includes(p));
  if (unknown.length) throw new PerfError('bad_option', `unknown panels: ${unknown.join(', ')}`);
  if (!isRce(target) && (target.profilerPort !== undefined || target.ecpPort !== undefined)) {
    throw new PerfError('bad_option', 'Resource Monitor takes a plain device IP; port overrides are not supported');
  }
  // Resource Monitor sends the token to this URL: hold it to the same rule as our own requests.
  if (isRce(target)) assertTokenUrl(target.instanceUrl);

  const args = [
    '--headless',
    isRce(target) ? `--emulator-url=${target.instanceUrl}` : `--device-ip=${target.host}`,
    `--channel-id=${channelId}`,
    `--output-file=${outFile}`,
    `--polling-interval=${pollingIntervalSec}`,
  ];
  if (panels?.length) args.push(`--panels=${panels.join(',')}`);
  return { args, env: isRce(target) ? { ROKU_CLOUD_EMULATOR_TOKEN: target.token } : {} };
}

/** Where Linux setups extract Roku's `roku-resource-monitor-linux-x64.tar.gz`. */
export const LINUX_RRM_EXE = '/opt/roku-resource-monitor/roku_resource_monitor';

/**
 * Path of the installed Resource Monitor: `ROKU_RRM_EXE`, else the newest Squirrel `app-*`
 * install on Windows, the macOS app bundle, or `linuxExe` on Linux. Undefined when none is found.
 */
export function findResourceMonitor(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  linuxExe: string = LINUX_RRM_EXE,
): string | undefined {
  if (env.ROKU_RRM_EXE) return env.ROKU_RRM_EXE;
  if (platform === 'linux') return existsSync(linuxExe) ? linuxExe : undefined;
  if (platform === 'win32' && env.LOCALAPPDATA) {
    const base = path.join(env.LOCALAPPDATA, 'roku_resource_monitor');
    if (!existsSync(base)) return undefined;
    const versions = readdirSync(base)
      .filter((d) => /^app-\d+(\.\d+)*$/.test(d))
      .sort((a, b) => cmpVersion(b.slice(4), a.slice(4)));
    for (const v of versions) {
      const exe = path.join(base, v, 'roku-resource-monitor.exe');
      if (existsSync(exe)) return exe;
    }
    return undefined;
  }
  if (platform === 'darwin') {
    // Checked 2026-12-03 on a Mac with Resource Monitor 4.2.18: the bundle's executable has this name.
    const exe = '/Applications/roku-resource-monitor.app/Contents/MacOS/roku-resource-monitor';
    return existsSync(exe) ? exe : undefined;
  }
  return undefined;
}

/**
 * The command that runs `exe` headless. The Linux build is an Electron app: it needs
 * `--no-sandbox` (a tarball install has no setuid sandbox helper), and a virtual display when none is set.
 */
export function resourceMonitorCommand(
  exe: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string[] {
  if (platform !== 'linux') return [exe];
  const app = [exe, '--no-sandbox', '--disable-gpu'];
  return env.DISPLAY ? app : ['xvfb-run', '-a', ...app];
}

function cmpVersion(a: string, b: string): number {
  const pa = a.split('.').map(Number), pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

const mtime = (p: string) => { try { return statSync(p).mtimeMs; } catch { return 0; } };

function killTree(pid: number): void {
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
  // A detached child leads its own group. Signal it only while a member lives: an empty group's id,
  // like the bare pid, may be reused. Every SIGKILL goes through here; stopGently's SIGTERM has its own check.
  else if (groupAlive(pid)) { try { process.kill(-pid, 'SIGKILL'); } catch { /* gone meanwhile */ } }
}

/**
 * True while any process of the group led by `pid` lives (POSIX). A group id stays taken while it
 * has a member, so signalling a live group can never hit a reused id. Always false on Windows.
 */
function groupAlive(pid: number): boolean {
  if (process.platform === 'win32') return false;
  try { process.kill(-pid, 0); return true; } catch (e: any) { return e.code === 'EPERM'; }
}

/**
 * Live Resource Monitor process groups, by leader pid. A detached child outlives its parent, so the
 * parent kills them on its way out. A group stays listed after its leader exits while other members live
 * (xvfb-run exits before Xvfb).
 */
const live = new Set<number>();
// Not `live.size`: a pid leaves `live` when its app exits, before that capture unhooks in `finally`.
let hooked = false;
const killLive = () => { for (const pid of live) killTree(pid); live.clear(); };
const onSignal = (signal: NodeJS.Signals) => {
  // Another listener owns this signal and may keep running; the exit hook still covers its process.exit().
  if (process.listenerCount(signal) > 1) return;
  killLive();
  unhook();
  // Listening turned off Node's default action; re-raise so the parent still exits as it would have.
  process.kill(process.pid, signal);
};
function unhook(): void {
  hooked = false;
  process.off('exit', killLive);
  process.off('SIGINT', onSignal);
  process.off('SIGTERM', onSignal);
}
function track(pid: number): void {
  if (!hooked) {
    hooked = true;
    process.on('exit', killLive);
    process.on('SIGINT', onSignal);
    process.on('SIGTERM', onSignal);
  }
  live.add(pid);
}

/**
 * Runs Roku Resource Monitor headless for `seconds`, then waits for its next session flush and
 * stops it. Headless RRM only writes `--output-file` on a 60 s backup timer and does no final
 * save on exit, so the file covers whole 60 s blocks: up to 60 s after the last flush is lost.
 */
export async function captureResourceMonitor(options: RrmCaptureOptions): Promise<RrmCaptureResult> {
  const { seconds, flushTimeoutMs = 75_000, signal } = options;
  for (const [k, v] of Object.entries({ seconds: seconds * 1000, flushTimeoutMs })) {
    if (!(Number.isFinite(v) && v > 0 && v <= MAX_TIMER_MS)) throw new PerfError('bad_option', `${k} out of range: ${v}`);
  }
  const outFile = path.resolve(options.outFile);
  const { args, env } = rrmArgs({ ...options, outFile });
  const exe = options.command ? undefined : findResourceMonitor();
  const command = options.command ?? (exe ? resourceMonitorCommand(exe) : ['']);
  if (!command[0]) {
    throw new PerfError('rrm_not_found', 'Roku Resource Monitor is not installed (or set ROKU_RRM_EXE to its executable)');
  }
  const secret = isRce(options.target) ? options.target.token : undefined;
  // Mask before any slicing; maskSecret also catches fragments (a cut-off or partly printed token).
  const redact = (s: string) => (secret ? maskSecret(s, secret) : s);

  if (signal?.aborted) throw new PerfError('aborted', 'Resource Monitor capture aborted before it started');

  mkdirSync(path.dirname(outFile), { recursive: true });
  rmSync(outFile, { force: true });

  const childEnv: NodeJS.ProcessEnv = { ...process.env, ...env };
  if (!secret) delete childEnv.ROKU_CLOUD_EMULATOR_TOKEN; // a LAN run must not inherit one
  const child = spawn(command[0], [...command.slice(1), ...args], {
    env: childEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    detached: process.platform !== 'win32',
  });
  // One raw buffer per stream, so a write on one can never split a token written on the other.
  // Masked only when a message is built.
  const logs = { out: '', err: '' };
  child.stdout?.on('data', (c: Buffer) => { logs.out = (logs.out + c.toString()).slice(-8_000); });
  child.stderr?.on('data', (c: Buffer) => { logs.err = (logs.err + c.toString()).slice(-8_000); });
  const log = () => `${logs.out}\n${logs.err}`;
  let done = false;
  let exitCode: number | null = null;
  const exited = new Promise<void>((resolve, reject) => {
    // Off the live list once its whole group is gone, so a parent exit never kills a pid that may be reused.
    child.on('exit', (code) => { done = true; exitCode = code; if (child.pid && !groupAlive(child.pid)) live.delete(child.pid); resolve(); });
    child.on('error', (e) => {
      done = true;
      const hint = command[0] === 'xvfb-run' ? ' (install xvfb, or set DISPLAY to a running X server)' : '';
      reject(new PerfError('rrm_not_found', `cannot start ${command[0]}: ${e.message}${hint}`, { cause: e }));
    });
  });
  exited.catch(() => {});
  /** Kills the app's process tree once, while it (or the rest of its group) still runs. */
  const stop = () => { if (child.pid && live.delete(child.pid)) killTree(child.pid); };
  /**
   * SIGTERMs the process group first, so the app and Xvfb can clean up (Xvfb removes its
   * display lock), then SIGKILLs what is left after `graceMs`. Windows has no SIGTERM: kill at once.
   */
  const stopGently = async (graceMs = 2_000) => {
    const pid = child.pid;
    if (!pid || process.platform === 'win32' || !groupAlive(pid)) return stop();
    // Also when the leader has exited on its own: the rest of its group gets the same chance.
    try { process.kill(-pid, 'SIGTERM'); } catch { return stop(); }
    // Wait for the whole group, not the leader: xvfb-run exits before Xvfb has removed its lock.
    const end = Date.now() + graceMs;
    while (groupAlive(pid) && Date.now() < end && !signal?.aborted) await wait(50);
    if (groupAlive(pid)) stop();
  };
  if (child.pid) track(child.pid);
  signal?.addEventListener('abort', stop, { once: true });
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  /** Polls `cond` every 100 ms until it holds, the app exits, or `ms` passes. Throws once `signal` aborts. */
  const until = async (ms: number, cond: () => boolean) => {
    const end = Date.now() + ms;
    while (!signal?.aborted && Date.now() < end && !done && !cond()) await wait(100);
    if (signal?.aborted) throw new PerfError('aborted', 'Resource Monitor capture aborted');
  };
  const tail = () => redact(log()).slice(-500);
  const exitError = () => {
    const errors = log().split(/\r?\n/).filter((l) => /^(Error|Warning):/.test(l)).join(' ');
    return new PerfError('rrm_exit', redact(`Resource Monitor exited (code ${exitCode}). ${errors || tail()}`), { exitCode: exitCode ?? undefined });
  };
  let flushed = false;
  let good: string | undefined; // the last session text that parsed

  try {
    await until(seconds * 1000, () => false);
    await Promise.race([exited, wait(0)]); // surface a spawn error
    await until(0, () => true); // an abort that landed during the race wins over the exit it caused
    if (done) throw exitError();

    const deadline = Date.now();
    await until(flushTimeoutMs, () => mtime(outFile) > deadline);
    flushed = mtime(outFile) > deadline;
    // RRM may still be writing; wait until the file parses (bounded) before stopping it.
    if (flushed) await until(10_000, () => (good = jsonText(outFile)) !== undefined);
    if (done && exitCode !== 0 && !flushed) throw exitError();
  } finally {
    // The abort listener stays on through the grace period: an abort there kills at once.
    if (signal?.aborted) stop(); else await stopGently();
    signal?.removeEventListener('abort', stop);
    if (child.pid) live.delete(child.pid);
    if (!live.size) unhook();
  }
  if (signal?.aborted) throw new PerfError('aborted', 'Resource Monitor capture aborted while stopping the app');

  if (!existsSync(outFile)) throw new PerfError('rrm_no_output', `no session file written to ${outFile}. ${tail()}`);
  let text = readFileSync(outFile, 'utf8');
  try { JSON.parse(text); } catch (e) {
    // Stopping the app can land in the middle of a rewrite: put back the last complete session.
    if (good === undefined) throw new PerfError('rrm_bad_output', `session file is not valid JSON (stopped mid-write?): ${outFile}`, { cause: e });
    writeFileSync(outFile, good);
    text = good;
  }
  return { path: outFile, bytes: Buffer.byteLength(text), flushed };
}

/** The file's text if it holds valid JSON, else undefined. */
function jsonText(file: string): string | undefined {
  try { const t = readFileSync(file, 'utf8'); JSON.parse(t); return t; } catch { return undefined; }
}

const MAX_TIMER_MS = 2 ** 31 - 1;

/**
 * Masks the secret and every fragment of it at least `min` characters long (a cut-off or
 * partly printed token), so no usable piece of it reaches an error message.
 */
function maskSecret(text: string, secret: string, min = 8): string {
  const w = Math.min(min, secret.length);
  if (!w) return text;
  const hit = new Uint8Array(text.length);
  for (let i = 0; i + w <= secret.length; i++) {
    const piece = secret.slice(i, i + w);
    for (let at = text.indexOf(piece); at !== -1; at = text.indexOf(piece, at + 1)) hit.fill(1, at, at + w);
  }
  let out = '';
  for (let i = 0; i < text.length; i++) {
    if (!hit[i]) out += text[i];
    else if (i === 0 || !hit[i - 1]) out += '***';
  }
  return out;
}
