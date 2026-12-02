// Live check against a device that is already running a dev channel built with withBsprof().
// It starts nothing and stops nothing, so it never begins a billed Cloud Emulator Run.
//
//   LAN: ROKU_PERF_HOST=192.168.1.50 npm run live
//   RCE: ROKU_RCE_TOKEN=... ROKU_PERF_RCE_DEVICE=<id or exact name> npm run live
//
// Optional: ROKU_PERF_SKIP_RRM=1 (no Resource Monitor installed), ROKU_PERF_OUT=out
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parseBsprof, buildHeaderInfo, buildParseStats } from 'bsprof-cli';
import { RceClient, assertTokenUrl } from 'roku-rce';
import { captureBsprof, captureResourceMonitor, findResourceMonitor } from '../dist/index.js';

const out = process.env.ROKU_PERF_OUT ?? 'out';
let target;
if (process.env.ROKU_PERF_HOST) {
  target = { host: process.env.ROKU_PERF_HOST };
} else if (process.env.ROKU_PERF_RCE_DEVICE && process.env.ROKU_RCE_TOKEN) {
  const ref = process.env.ROKU_PERF_RCE_DEVICE;
  const rce = new RceClient({ token: process.env.ROKU_RCE_TOKEN });
  const device = (await rce.listDevices()).find((d) => String(d.id) === ref || d.name === ref);
  const instanceUrl = device?.running_device?.instance_api_url;
  if (!instanceUrl) throw new Error(`Cloud Device ${ref} has no running Run; start one first (roku-rce start).`);
  target = { instanceUrl, token: process.env.ROKU_RCE_TOKEN };
} else {
  throw new Error('Set ROKU_PERF_HOST, or ROKU_RCE_TOKEN and ROKU_PERF_RCE_DEVICE.');
}

const launch = async () => {
  // The profiler capture presses Home at the end; relaunch the dev channel for the next step.
  if ('host' in target) await fetch(`http://${target.host}:8060/launch/dev`, { method: 'POST' });
  else {
    const url = assertTokenUrl(`${target.instanceUrl.replace(/\/+$/, '')}/api/v0/ports/8060/http/launch/dev`);
    await fetch(url, { method: 'POST', redirect: 'error', headers: { Authorization: `Bearer ${target.token}` } });
  }
  await new Promise((r) => setTimeout(r, 5000));
};

const b = await captureBsprof({ target, out: path.join(out, 'live.bsprof'), seconds: 20 });
console.log('bsprof', b);
const profile = parseBsprof(readFileSync(b.path));
const { duration } = buildHeaderInfo(profile);
const { errors, entries } = buildParseStats(profile);
console.log('bsprof parse', { duration, entries, errors });
if (b.endedBy !== 'device' || b.bytes === 0 || errors !== 0 || !(duration > 0)) process.exitCode = 1;

// Session JSON key for each panel (session.live), from Resource Monitor 5.1.0 output.
const PANEL_KEYS = {
  memory: 'channel_system_memory_usage',
  graphics_memory: 'channel_graphics_memory_usage',
  cpu: 'channel_cpu_usage',
  scenegraph_nodes: 'channel_graph_metrics',
  frame_rate: 'graphics_rendering_frame_rate',
  registry_usage: 'registry_usage',
  sgrendezvous: 'sgrendezvous',
  object_byte_count: 'bs_objects',
};

if (process.env.ROKU_PERF_SKIP_RRM !== '1') {
  if (!findResourceMonitor()) throw new Error('Resource Monitor not found; set ROKU_RRM_EXE or ROKU_PERF_SKIP_RRM=1');
  await launch();
  const panels = Object.keys(PANEL_KEYS);
  const r = await captureResourceMonitor({ target, outFile: path.join(out, 'live-rrm.json'), seconds: 30, panels });
  console.log('rrm', r);
  const live = JSON.parse(readFileSync(r.path, 'utf8')).session?.live ?? {};
  const missing = panels.filter((p) => !(live[PANEL_KEYS[p]]?.length > 0));
  console.log('rrm panels missing', missing);
  if (!r.flushed || missing.length) process.exitCode = 1;
}
