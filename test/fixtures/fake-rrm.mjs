// Stands in for roku-resource-monitor.exe --headless. FAKE_RRM_MODE: ok | exit2 | noflush | straddle | prefix | interleave | midwrite | stubborn | leader | orphan.
import { writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';

if (process.env.FAKE_RRM_HELPER) {
  // The leader's helper, like Xvfb under xvfb-run: same process group, slow to clean up on SIGTERM.
  writeFileSync(`${process.env.FAKE_RRM_HELPER}.pid`, String(process.pid));
  process.on('SIGTERM', () => setTimeout(() => { writeFileSync(process.env.FAKE_RRM_HELPER, ''); process.exit(0); }, 300));
  setInterval(() => {}, 1000);
} else {

const args = Object.fromEntries(
  process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => {
    const [k, ...v] = a.slice(2).split('=');
    return [k, v.join('=') || true];
  }),
);
const mode = process.env.FAKE_RRM_MODE ?? 'ok';
writeFileSync(`${args['output-file']}.argv.json`, JSON.stringify({
  pid: process.pid,
  argv: process.argv.slice(2),
  tokenFromEnv: process.env.ROKU_CLOUD_EMULATOR_TOKEN ?? null,
}));
if (mode === 'leader' || mode === 'orphan') {
  // Like xvfb-run: starts a helper in the same process group, then exits at once on SIGTERM.
  spawn(process.execPath, [process.argv[1]], { env: { ...process.env, FAKE_RRM_HELPER: `${args['output-file']}.helper-term` }, stdio: 'ignore' });
}
if (mode === 'orphan') {
  // The leader dies on its own and leaves its helper running, like a crashed xvfb-run.
  setTimeout(() => { writeFileSync(`${args['output-file']}.leader-gone`, ''); process.exit(2); }, 300);
}

if (mode === 'straddle') {
  // No "Error:" line, so the caller falls back to the log tail; its 500-char cut lands inside the token.
  console.error('A'.repeat(1000) + (process.env.ROKU_CLOUD_EMULATOR_TOKEN ?? '') + 'B'.repeat(490));
  process.exit(2);
}
if (mode === 'prefix') {
  // The app prints only the start of the token, then exits.
  console.error('Error: auth header ' + (process.env.ROKU_CLOUD_EMULATOR_TOKEN ?? '').slice(0, 9));
  process.exit(1);
}
if (mode === 'interleave') {
  // The token goes to stdout in two writes, with a stderr write in between.
  const t = process.env.ROKU_CLOUD_EMULATOR_TOKEN ?? '';
  const half = Math.floor(t.length / 2);
  const write = (s, chunk) => new Promise((r) => s.write(chunk, r));
  await write(process.stdout, 'Error: ' + t.slice(0, half));
  await new Promise((r) => setTimeout(r, 50));
  await write(process.stderr, 'x');
  await new Promise((r) => setTimeout(r, 50));
  await write(process.stdout, t.slice(half) + '\n');
  process.exit(1);
}
if (mode === 'exit2') {
  console.error('Error: This device is in limited mode, you can\'t use this tool with it. token=' + (process.env.ROKU_CLOUD_EMULATOR_TOKEN ?? ''));
  process.exit(2);
}
// Like Xvfb removing its lock file: proof that the caller let the app clean up. stubborn ignores SIGTERM.
process.on('SIGTERM', () => {
  if (mode === 'stubborn') return;
  writeFileSync(`${args['output-file']}.term`, '');
  process.exit(0);
});
console.error('Session started. Running...');
if (mode === 'midwrite') {
  // Mostly caught mid-write: valid JSON for ~2 ms, then a truncated copy for ~20 ms, over and over.
  const full = JSON.stringify({ device: {}, channel: { id: args['channel-id'] }, metadata: {}, session: { live: {} } });
  const loop = () => {
    writeFileSync(args['output-file'], full);
    setTimeout(() => { writeFileSync(args['output-file'], full.slice(0, 20)); setTimeout(loop, 20); }, 2);
  };
  setTimeout(loop, 300);
} else {
let n = 0;
setInterval(() => {
  n++;
  if (mode === 'noflush') return;
  writeFileSync(args['output-file'], JSON.stringify({ device: {}, channel: { id: args['channel-id'] }, metadata: {}, session: { live: { ticks: n } } }));
}, 100);
}
}
