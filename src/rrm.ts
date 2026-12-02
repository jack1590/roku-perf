import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync, statSync, mkdirSync } from 'node:fs';
import path from 'node:path';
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
  /** Executable plus leading args. Default: `findResourceMonitor()`. */
  command?: string[];
  /** How long to wait for a flush after `seconds`. Default 75000 (one 60 s backup cycle plus margin). */
  flushTimeoutMs?: number;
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

/**
 * Path of the installed Resource Monitor: `ROKU_RRM_EXE`, else the newest Squirrel `app-*`
 * install on Windows, else the macOS app bundle. Undefined when none is found.
 */
export function findResourceMonitor(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | undefined {
  if (env.ROKU_RRM_EXE) return env.ROKU_RRM_EXE;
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
    // ponytail: bundle name inferred from productName, not checked on a Mac; set ROKU_RRM_EXE if it differs.
    const exe = '/Applications/roku-resource-monitor.app/Contents/MacOS/roku-resource-monitor';
    return existsSync(exe) ? exe : undefined;
  }
  return undefined;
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
  else { try { process.kill(-pid, 'SIGKILL'); } catch { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } } }
}

/**
 * Runs Roku Resource Monitor headless for `seconds`, then waits for its next session flush and
 * stops it. Headless RRM only writes `--output-file` on a 60 s backup timer and does no final
 * save on exit, so the file covers whole 60 s blocks: up to 60 s after the last flush is lost.
 */
export async function captureResourceMonitor(options: RrmCaptureOptions): Promise<RrmCaptureResult> {
  const { seconds, flushTimeoutMs = 75_000 } = options;
  if (!(seconds > 0)) throw new PerfError('bad_option', `seconds must be > 0, got ${seconds}`);
  const outFile = path.resolve(options.outFile);
  const { args, env } = rrmArgs({ ...options, outFile });
  const command = options.command ?? [findResourceMonitor() ?? ''];
  if (!command[0]) {
    throw new PerfError('rrm_not_found', 'Roku Resource Monitor is not installed (or set ROKU_RRM_EXE to its executable)');
  }
  const secret = 'token' in options.target ? options.target.token : undefined;
  const redact = (s: string) => (secret ? s.split(secret).join('***') : s);

  mkdirSync(path.dirname(outFile), { recursive: true });
  rmSync(outFile, { force: true });

  const child = spawn(command[0], [...command.slice(1), ...args], {
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    detached: process.platform !== 'win32',
  });
  let log = '';
  const collect = (c: Buffer) => { log = (log + c.toString()).slice(-8_000); };
  child.stdout?.on('data', collect);
  child.stderr?.on('data', collect);
  const exited = new Promise<number | null>((resolve, reject) => {
    child.on('exit', (code) => resolve(code));
    child.on('error', (e) => reject(new PerfError('rrm_not_found', `cannot start ${command[0]}: ${e.message}`, { cause: e })));
  });
  let done = false;
  exited.finally(() => { done = true; }).catch(() => {});
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  let flushed = false;

  try {
    const until = (ms: number, cond: () => boolean) => Promise.race([
      exited.then(() => {}),
      (async () => { const end = Date.now() + ms; while (Date.now() < end && !cond()) await wait(100); })(),
    ]);

    await until(seconds * 1000, () => done);
    if (done) {
      const code = await exited;
      const errors = log.split(/\r?\n/).filter((l) => /^(Error|Warning):/.test(l)).join(' ');
      throw new PerfError('rrm_exit', redact(`Resource Monitor exited early (code ${code}). ${errors || log.slice(-500)}`), { exitCode: code ?? undefined });
    }

    const deadline = Date.now();
    await until(flushTimeoutMs, () => mtime(outFile) > deadline);
    flushed = mtime(outFile) > deadline;
    if (flushed) await wait(1_000); // RRM rewrites the file through a temp stream; let it land
  } finally {
    if (!done && child.pid) killTree(child.pid);
  }

  if (!existsSync(outFile)) throw new PerfError('rrm_no_output', redact(`no session file written to ${outFile}. ${log.slice(-500)}`));
  const text = readFileSync(outFile, 'utf8');
  try { JSON.parse(text); } catch (e) {
    throw new PerfError('rrm_bad_output', `session file is not valid JSON (stopped mid-write?): ${outFile}`, { cause: e });
  }
  return { path: outFile, bytes: Buffer.byteLength(text), flushed };
}
