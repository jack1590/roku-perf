// Stands in for roku-resource-monitor.exe --headless. FAKE_RRM_MODE: ok | exit2 | noflush.
import { writeFileSync } from 'node:fs';

const args = Object.fromEntries(
  process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => {
    const [k, ...v] = a.slice(2).split('=');
    return [k, v.join('=') || true];
  }),
);
const mode = process.env.FAKE_RRM_MODE ?? 'ok';
writeFileSync(`${args['output-file']}.argv.json`, JSON.stringify({
  argv: process.argv.slice(2),
  tokenFromEnv: process.env.ROKU_CLOUD_EMULATOR_TOKEN ?? null,
}));

if (mode === 'straddle') {
  // No "Error:" line, so the caller falls back to the log tail; its 500-char cut lands inside the token.
  console.error('A'.repeat(1000) + (process.env.ROKU_CLOUD_EMULATOR_TOKEN ?? '') + 'B'.repeat(490));
  process.exit(2);
}
if (mode === 'exit2') {
  console.error('Error: This device is in limited mode, you can\'t use this tool with it. token=' + (process.env.ROKU_CLOUD_EMULATOR_TOKEN ?? ''));
  process.exit(2);
}
console.error('Session started. Running...');
let n = 0;
setInterval(() => {
  n++;
  if (mode === 'noflush') return;
  writeFileSync(args['output-file'], JSON.stringify({ device: {}, channel: { id: args['channel-id'] }, metadata: {}, session: { live: { ticks: n } } }));
}, 100);
