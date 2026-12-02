import { PerfError } from './errors.js';

export interface BsprofManifestOptions {
  /** Track allocations (`bsprof_enable_mem`). Default true. */
  memory?: boolean;
  /** Line-level CPU data (`bsprof_enable_lines`). Default true. */
  lines?: boolean;
  /** Start paused (`bsprof_pause_on_start`); resume with `bsprof-resume` on port 8080. Default false. */
  pauseOnStart?: boolean;
  /** Fraction of calls sampled, in (0, 1] (`bsprof_sample_ratio`). Default: the device's. */
  sampleRatio?: number;
}

/**
 * Returns the channel manifest with BrightScript Profiler streaming enabled
 * (`bsprof_data_dest=network`, read by `captureBsprof`). Existing `bsprof_*` lines are replaced.
 */
export function withBsprof(manifest: string, options: BsprofManifestOptions = {}): string {
  const { memory = true, lines = true, pauseOnStart, sampleRatio } = options;
  if (sampleRatio !== undefined && !(sampleRatio > 0 && sampleRatio <= 1)) {
    throw new PerfError('bad_option', `sampleRatio must be in (0, 1], got ${sampleRatio}`);
  }
  const keep = manifest.split(/\r?\n/).filter((l) => !/^\s*bsprof_/.test(l));
  while (keep.length && keep[keep.length - 1].trim() === '') keep.pop();
  const flag = (b: boolean) => (b ? '1' : '0');
  const add = [
    'bsprof_enable=1',
    'bsprof_data_dest=network',
    `bsprof_enable_mem=${flag(memory)}`,
    `bsprof_enable_lines=${flag(lines)}`,
  ];
  if (pauseOnStart !== undefined) add.push(`bsprof_pause_on_start=${flag(pauseOnStart)}`);
  if (sampleRatio !== undefined) add.push(`bsprof_sample_ratio=${sampleRatio}`);
  return [...keep, ...add, ''].join('\n');
}
