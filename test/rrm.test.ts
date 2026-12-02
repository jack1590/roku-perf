import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { rrmArgs, findResourceMonitor, captureResourceMonitor } from '../src/rrm.js';

const fake = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../test/fixtures/fake-rrm.mjs');
const tmp = () => mkdtempSync(path.join(tmpdir(), 'roku-perf-rrm-'));
const rce = { instanceUrl: 'https://device.rce.roku.com/instance/abc', token: 'secret-token' };

test('rrmArgs for a LAN device', () => {
  const { args, env } = rrmArgs({ target: { host: '10.0.0.7' }, outFile: '/x/s.json', panels: ['cpu', 'memory'], pollingIntervalSec: 2 });
  assert.deepEqual(args, ['--headless', '--device-ip=10.0.0.7', '--channel-id=dev', '--output-file=/x/s.json', '--polling-interval=2', '--panels=cpu,memory']);
  assert.deepEqual(env, {});
});

test('rrmArgs for RCE passes the token in the environment, never in argv', () => {
  const { args, env } = rrmArgs({ target: rce, outFile: '/x/s.json', channelId: '12345' });
  assert.ok(args.includes('--emulator-url=https://device.rce.roku.com/instance/abc'));
  assert.ok(args.includes('--channel-id=12345'));
  assert.ok(!args.join(' ').includes('secret-token'));
  assert.deepEqual(env, { ROKU_CLOUD_EMULATOR_TOKEN: 'secret-token' });
});

test('rrmArgs refuses an instance URL the token must not reach', () => {
  for (const instanceUrl of ['http://device.rce.roku.com/instance/a', 'https://evil.example/instance/a', 'https://rce.roku.com.evil.com/i']) {
    assert.throws(() => rrmArgs({ target: { instanceUrl, token: 't' }, outFile: '/x/s.json' }));
  }
});

test('rrmArgs validates its options', () => {
  const t = { host: '10.0.0.7' };
  assert.throws(() => rrmArgs({ target: t, outFile: '/x/s.txt' }), { code: 'bad_option' });
  assert.throws(() => rrmArgs({ target: t, outFile: '/x/s.json', pollingIntervalSec: 11 }), { code: 'bad_option' });
  assert.throws(() => rrmArgs({ target: t, outFile: '/x/s.json', panels: ['gpu' as any] }), { code: 'bad_option' });
  assert.throws(() => rrmArgs({ target: { host: '1.2.3.4', profilerPort: 1 }, outFile: '/x/s.json' }), { code: 'bad_option' });
});

test('findResourceMonitor prefers ROKU_RRM_EXE, then the newest Squirrel app-* folder on Windows', () => {
  const root = tmp();
  const base = path.join(root, 'roku_resource_monitor');
  for (const v of ['app-5.0.9', 'app-5.1.0']) {
    mkdirSync(path.join(base, v), { recursive: true });
    writeFileSync(path.join(base, v, 'roku-resource-monitor.exe'), '');
  }
  assert.equal(findResourceMonitor({ LOCALAPPDATA: root }, 'win32'), path.join(base, 'app-5.1.0', 'roku-resource-monitor.exe'));
  assert.equal(findResourceMonitor({ LOCALAPPDATA: root, ROKU_RRM_EXE: 'C:/x/rrm.exe' }, 'win32'), 'C:/x/rrm.exe');
  assert.equal(findResourceMonitor({ LOCALAPPDATA: tmp() }, 'win32'), undefined);
});

test('captures, waits for the next flush after the duration, and returns valid JSON', async () => {
  const outFile = path.join(tmp(), 'session.json');
  const r = await captureResourceMonitor({ target: rce, outFile, seconds: 0.3, command: [process.execPath, fake] });
  assert.equal(r.path, outFile);
  assert.equal(r.flushed, true);
  assert.equal(JSON.parse(readFileSync(outFile, 'utf8')).channel.id, 'dev');
  const seen = JSON.parse(readFileSync(`${outFile}.argv.json`, 'utf8'));
  assert.equal(seen.tokenFromEnv, 'secret-token');
  assert.ok(!seen.argv.join(' ').includes('secret-token'));
});

test('an early exit is an rrm_exit error with the exit code and a redacted message', async () => {
  const outFile = path.join(tmp(), 'session.json');
  process.env.FAKE_RRM_MODE = 'exit2';
  try {
    await assert.rejects(captureResourceMonitor({ target: rce, outFile, seconds: 5, command: [process.execPath, fake] }), (e: any) => {
      assert.equal(e.code, 'rrm_exit');
      assert.equal(e.exitCode, 2);
      assert.match(e.message, /limited mode/);
      assert.doesNotMatch(e.message, /secret-token/);
      return true;
    });
  } finally { delete process.env.FAKE_RRM_MODE; }
});

test('a token cut by the log tail is still not leaked', async () => {
  const outFile = path.join(tmp(), 'session.json');
  process.env.FAKE_RRM_MODE = 'straddle';
  try {
    await assert.rejects(captureResourceMonitor({ target: rce, outFile, seconds: 5, command: [process.execPath, fake] }), (e: any) => {
      assert.equal(e.code, 'rrm_exit');
      assert.doesNotMatch(e.message, /ret-token|secret/);
      return true;
    });
  } finally { delete process.env.FAKE_RRM_MODE; }
});

for (const mode of ['prefix', 'interleave']) {
  test(`a token fragment in the app's output is not leaked (${mode})`, async () => {
    const outFile = path.join(tmp(), 'session.json');
    process.env.FAKE_RRM_MODE = mode;
    try {
      await assert.rejects(captureResourceMonitor({ target: rce, outFile, seconds: 5, command: [process.execPath, fake] }), (e: any) => {
        assert.equal(e.code, 'rrm_exit');
        assert.doesNotMatch(e.message, /secret|token/);
        return true;
      });
    } finally { delete process.env.FAKE_RRM_MODE; }
  });
}

test('a LAN run does not pass an inherited RCE token to the app', async () => {
  const outFile = path.join(tmp(), 'session.json');
  process.env.ROKU_CLOUD_EMULATOR_TOKEN = 'inherited';
  try {
    await captureResourceMonitor({ target: { host: '10.0.0.7' }, outFile, seconds: 0.2, command: [process.execPath, fake] });
    assert.equal(JSON.parse(readFileSync(`${outFile}.argv.json`, 'utf8')).tokenFromEnv, null);
  } finally { delete process.env.ROKU_CLOUD_EMULATOR_TOKEN; }
});

test('no file after the flush window is an rrm_no_output error', async () => {
  const outFile = path.join(tmp(), 'session.json');
  process.env.FAKE_RRM_MODE = 'noflush';
  try {
    await assert.rejects(
      captureResourceMonitor({ target: { host: '10.0.0.7' }, outFile, seconds: 0.1, flushTimeoutMs: 300, command: [process.execPath, fake] }),
      { code: 'rrm_no_output' },
    );
    assert.equal(existsSync(outFile), false);
  } finally { delete process.env.FAKE_RRM_MODE; }
});
