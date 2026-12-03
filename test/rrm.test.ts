import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { rrmArgs, findResourceMonitor, captureResourceMonitor, resourceMonitorCommand, LINUX_RRM_EXE } from '../src/rrm.js';
import { spawn } from 'node:child_process';
import { getEventListeners } from 'node:events';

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

test('findResourceMonitor on Linux: ROKU_RRM_EXE, else the /opt install when it exists', () => {
  const exe = path.join(tmp(), 'roku_resource_monitor');
  assert.equal(LINUX_RRM_EXE, '/opt/roku-resource-monitor/roku_resource_monitor');
  assert.equal(findResourceMonitor({}, 'linux', exe), undefined);
  writeFileSync(exe, '');
  assert.equal(findResourceMonitor({}, 'linux', exe), exe);
  assert.equal(findResourceMonitor({ ROKU_RRM_EXE: '/x/rrm' }, 'linux', exe), '/x/rrm');
});

test('resourceMonitorCommand wraps the Linux app in xvfb-run only when there is no display', () => {
  assert.deepEqual(resourceMonitorCommand('/opt/r/rrm', {}, 'linux'), ['xvfb-run', '-a', '/opt/r/rrm', '--no-sandbox', '--disable-gpu']);
  assert.deepEqual(resourceMonitorCommand('/opt/r/rrm', { DISPLAY: ':0' }, 'linux'), ['/opt/r/rrm', '--no-sandbox', '--disable-gpu']);
  assert.deepEqual(resourceMonitorCommand('C:/r/rrm.exe', {}, 'win32'), ['C:/r/rrm.exe']);
  assert.deepEqual(resourceMonitorCommand('/Applications/r', {}, 'darwin'), ['/Applications/r']);
});

test('with no command, captureResourceMonitor spawns resourceMonitorCommand(findResourceMonitor())', { skip: process.platform !== 'linux' }, async () => {
  // A shell wrapper stands in for the installed app, so the Linux flags reach a real process.
  const dir = tmp();
  const exe = path.join(dir, 'rrm.sh');
  writeFileSync(exe, `#!/bin/sh\nexec '${process.execPath}' '${fake}' "$@"\n`, { mode: 0o755 });
  const saved = { ROKU_RRM_EXE: process.env.ROKU_RRM_EXE, DISPLAY: process.env.DISPLAY };
  process.env.ROKU_RRM_EXE = exe;
  process.env.DISPLAY = ':99'; // skips xvfb-run, which the test runner may not have
  try {
    const outFile = path.join(dir, 's.json');
    const r = await captureResourceMonitor({ target: rce, outFile, seconds: 0.3 });
    assert.equal(r.flushed, true);
    const { argv } = JSON.parse(readFileSync(`${outFile}.argv.json`, 'utf8'));
    assert.deepEqual(argv.slice(0, 3), ['--no-sandbox', '--disable-gpu', '--headless']);
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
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

test('stopping the app mid-write still returns the last complete session', async () => {
  for (let i = 0; i < 5; i++) {
    const outFile = path.join(tmp(), 'session.json');
    process.env.FAKE_RRM_MODE = 'midwrite';
    try {
      const r = await captureResourceMonitor({ target: rce, outFile, seconds: 0.2, command: [process.execPath, fake] });
      assert.equal(r.flushed, true);
      assert.equal(JSON.parse(readFileSync(outFile, 'utf8')).channel.id, 'dev');
    } finally { delete process.env.FAKE_RRM_MODE; }
  }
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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e: any) { return e.code === 'EPERM'; } };
async function waitFor(cond: () => boolean, ms = 5_000): Promise<boolean> {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await sleep(50);
  return cond();
}
/** The fake's pid, once it has started (0 before). */
/** The fake's helper pid, or 0 if it never wrote one (so a cleanup can't hide the real failure). */
const helperPid = (outFile: string): number => {
  try { return Number(readFileSync(`${outFile}.helper-term.pid`, 'utf8')); } catch { return 0; }
};
const fakePid = (outFile: string): number => {
  try { return JSON.parse(readFileSync(`${outFile}.argv.json`, 'utf8')).pid; } catch { return 0; }
};
const lan = { host: '10.0.0.7' };

test('an abort mid-capture kills the app right away and rejects with aborted', async () => {
  const outFile = path.join(tmp(), 'session.json');
  const ac = new AbortController();
  const run = captureResourceMonitor({ target: lan, outFile, seconds: 5, command: [process.execPath, fake], signal: ac.signal });
  run.catch(() => {});
  assert.ok(await waitFor(() => fakePid(outFile) > 0), 'fake never started');
  const pid = fakePid(outFile);
  ac.abort();
  await assert.rejects(Promise.race([run, sleep(2_000).then(() => { throw new Error('abort ignored'); })]), { code: 'aborted' });
  try {
    assert.ok(await waitFor(() => !alive(pid)), `fake ${pid} still running`);
  } finally { if (alive(pid)) process.kill(pid); }
});

test('a finished capture stops the app with SIGTERM first, so it can clean up (Xvfb removes its lock)', { skip: process.platform === 'win32' }, async () => {
  const outFile = path.join(tmp(), 'session.json');
  const r = await captureResourceMonitor({ target: lan, outFile, seconds: 0.3, command: [process.execPath, fake] });
  assert.equal(r.flushed, true);
  assert.ok(await waitFor(() => existsSync(`${outFile}.term`), 2_000), 'the app never saw SIGTERM');
});

test('when the leader exits first, the rest of its group still gets the grace period', { skip: process.platform === 'win32' }, async () => {
  // xvfb-run exits on SIGTERM before Xvfb has removed its display lock.
  const outFile = path.join(tmp(), 'session.json');
  process.env.FAKE_RRM_MODE = 'leader';
  try {
    await captureResourceMonitor({ target: lan, outFile, seconds: 0.3, command: [process.execPath, fake] });
    assert.ok(await waitFor(() => existsSync(`${outFile}.helper-term`), 2_000), 'the helper was killed before it cleaned up');
  } finally { delete process.env.FAKE_RRM_MODE; }
});

test('a leader that exits on its own still gets its group stopped', { skip: process.platform === 'win32' }, async () => {
  const outFile = path.join(tmp(), 'session.json');
  process.env.FAKE_RRM_MODE = 'orphan';
  try {
    await assert.rejects(captureResourceMonitor({ target: lan, outFile, seconds: 2, command: [process.execPath, fake] }), { code: 'rrm_exit' });
    assert.ok(await waitFor(() => existsSync(`${outFile}.helper-term`), 2_000), 'the orphaned helper never got SIGTERM');
  } finally {
    delete process.env.FAKE_RRM_MODE;
    const helper = helperPid(outFile);
    if (helper && alive(helper)) process.kill(helper, 'SIGKILL');
  }
});

test('an abort during the SIGTERM grace period kills at once and rejects with aborted', { skip: process.platform === 'win32' }, async () => {
  const outFile = path.join(tmp(), 'session.json');
  process.env.FAKE_RRM_MODE = 'stubborn';
  const ac = new AbortController();
  try {
    const started = Date.now();
    const run = captureResourceMonitor({ target: lan, outFile, seconds: 0.3, command: [process.execPath, fake], signal: ac.signal });
    run.catch(() => {});
    await sleep(1_000); // the capture is done (~0.4 s); the app is in its 2 s grace period
    ac.abort();
    await assert.rejects(run, { code: 'aborted' });
    assert.ok(Date.now() - started < 1_800, `abort waited out the grace period (${Date.now() - started} ms)`);
    const pid = fakePid(outFile);
    try { assert.ok(await waitFor(() => !alive(pid), 1_000), `fake ${pid} still running`); } finally { if (alive(pid)) process.kill(pid, 'SIGKILL'); }
  } finally { delete process.env.FAKE_RRM_MODE; }
});

test('an app that ignores SIGTERM is killed after the grace period', { skip: process.platform === 'win32' }, async () => {
  const outFile = path.join(tmp(), 'session.json');
  process.env.FAKE_RRM_MODE = 'stubborn';
  try {
    const started = Date.now();
    const r = await captureResourceMonitor({ target: lan, outFile, seconds: 0.3, command: [process.execPath, fake] });
    assert.equal(r.flushed, true);
    assert.ok(Date.now() - started < 6_000, 'grace period too long');
    const pid = fakePid(outFile);
    try {
      assert.ok(await waitFor(() => !alive(pid), 1_000), `fake ${pid} still running`);
    } finally { if (alive(pid)) process.kill(pid, 'SIGKILL'); }
  } finally { delete process.env.FAKE_RRM_MODE; }
});

test('a missing xvfb-run says how to fix it', { skip: process.platform !== 'linux' }, async () => {
  const saved = { ROKU_RRM_EXE: process.env.ROKU_RRM_EXE, DISPLAY: process.env.DISPLAY, PATH: process.env.PATH };
  process.env.ROKU_RRM_EXE = '/nonexistent/roku_resource_monitor';
  delete process.env.DISPLAY;
  process.env.PATH = tmp(); // no xvfb-run on it
  try {
    await assert.rejects(
      captureResourceMonitor({ target: lan, outFile: path.join(tmp(), 's.json'), seconds: 0.1 }),
      (e: any) => e.code === 'rrm_not_found' && /install xvfb|set DISPLAY/.test(e.message),
    );
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
});

test('an already-aborted signal rejects before the app is spawned', async () => {
  const outFile = path.join(tmp(), 'session.json');
  await assert.rejects(
    captureResourceMonitor({ target: lan, outFile, seconds: 0.2, command: [process.execPath, fake], signal: AbortSignal.abort() }),
    { code: 'aborted' },
  );
  await sleep(300);
  assert.equal(existsSync(`${outFile}.argv.json`), false);
});

test('concurrent captures share one exit/SIGINT/SIGTERM handler each, removed afterwards', async () => {
  const events = ['exit', 'SIGINT', 'SIGTERM'] as const;
  const counts = () => events.map((e) => process.listenerCount(e));
  const before = counts();
  const ac = new AbortController();
  const runs = [0, 1].map(() => captureResourceMonitor({
    target: lan, outFile: path.join(tmp(), 'session.json'), seconds: 0.3, command: [process.execPath, fake], signal: ac.signal,
  }));
  assert.deepEqual(counts(), before.map((n) => n + 1));
  await Promise.all(runs);
  assert.deepEqual(counts(), before);
  assert.equal(getEventListeners(ac.signal, 'abort').length, 0);
});

const rrmModule = new URL('../src/rrm.js', import.meta.url).href;
/** Runs a Node parent that starts a capture, then does `action` once the fake is up. */
async function parentDoing(action: string): Promise<{ code: number | null; signal: string | null; pid: number; outFile: string }> {
  const outFile = path.join(tmp(), 'session.json');
  const script = `
import { captureResourceMonitor } from ${JSON.stringify(rrmModule)};
import { readFileSync } from 'node:fs';
const OUT = ${JSON.stringify(outFile)};
captureResourceMonitor({ target: { host: '10.0.0.7' }, outFile: ${JSON.stringify(outFile)}, seconds: 20, command: [process.execPath, ${JSON.stringify(fake)}] }).catch(() => {});
const t = setInterval(() => {
  try { JSON.parse(readFileSync(${JSON.stringify(`${outFile}.argv.json`)}, 'utf8')); } catch { return; }
  clearInterval(t);
  ${action}
}, 50);`;
  const parent = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: 'ignore' });
  const ended = new Promise<{ code: number | null; signal: string | null }>((r) => parent.on('exit', (code, signal) => r({ code, signal })));
  const result = await Promise.race([ended, sleep(8_000).then(() => null)]);
  const pid = fakePid(outFile);
  if (!result) {
    parent.kill('SIGKILL');
    if (pid && alive(pid)) process.kill(pid);
    assert.fail('parent did not exit');
  }
  return { ...result, pid, outFile };
}

test('a parent that exits mid-capture leaves no Resource Monitor running', async () => {
  const { code, pid } = await parentDoing('process.exit(3);');
  assert.equal(code, 3);
  assert.ok(pid > 0);
  try {
    assert.ok(await waitFor(() => !alive(pid)), `fake ${pid} outlived its parent`);
  } finally { if (alive(pid)) process.kill(pid); }
});

test('a parent that exits after the leader died still kills the rest of its group', { skip: process.platform === 'win32' }, async () => {
  process.env.FAKE_RRM_MODE = 'orphan';
  let outFile = '';
  try {
    const r = await parentDoing(`const leaderGone = OUT + '.leader-gone';
  const w = setInterval(() => { try { readFileSync(leaderGone); } catch { return; } clearInterval(w); setTimeout(() => process.exit(3), 50); }, 20);`);
    outFile = r.outFile;
    assert.equal(r.code, 3);
  } finally { delete process.env.FAKE_RRM_MODE; }
  const helper = helperPid(outFile);
  assert.ok(helper > 0, 'the helper never started');
  try {
    assert.ok(await waitFor(() => !alive(helper)), `helper ${helper} outlived its parent`);
  } finally { if (alive(helper)) process.kill(helper, 'SIGKILL'); }
});

test('a parent sent SIGTERM mid-capture kills the app and still exits', async () => {
  // On Windows a real SIGTERM terminates without running handlers, so there it is emitted in-process.
  const { signal, pid } = await parentDoing(process.platform === 'win32' ? "process.emit('SIGTERM', 'SIGTERM');" : "process.kill(process.pid, 'SIGTERM');");
  if (process.platform !== 'win32') assert.equal(signal, 'SIGTERM');
  assert.ok(pid > 0);
  try {
    assert.ok(await waitFor(() => !alive(pid)), `fake ${pid} outlived its parent`);
  } finally { if (alive(pid)) process.kill(pid); }
});

test('a SIGTERM the host handles itself leaves the capture running', async () => {
  const hostHandler = () => {};
  process.on('SIGTERM', hostHandler);
  try {
    const run = captureResourceMonitor({ target: lan, outFile: path.join(tmp(), 'session.json'), seconds: 0.3, command: [process.execPath, fake] });
    process.emit('SIGTERM', 'SIGTERM');
    assert.equal((await run).flushed, true);
  } finally { process.off('SIGTERM', hostHandler); }
});

test('a capture that starts while another one is ending does not register the handlers twice', async () => {
  const events = ['exit', 'SIGINT', 'SIGTERM'] as const;
  const counts = () => events.map((e) => process.listenerCount(e));
  const before = counts();
  const first = path.join(tmp(), 'session.json');
  process.env.FAKE_RRM_MODE = 'exit2';
  const a = captureResourceMonitor({ target: lan, outFile: first, seconds: 5, command: [process.execPath, fake] });
  delete process.env.FAKE_RRM_MODE;
  a.catch(() => {});
  // Start the second one after the first app has exited but before its capture has finished.
  assert.ok(await waitFor(() => fakePid(first) > 0 && !alive(fakePid(first))));
  await sleep(20);
  const b = captureResourceMonitor({ target: lan, outFile: path.join(tmp(), 'session.json'), seconds: 0.3, command: [process.execPath, fake] });
  await assert.rejects(a, { code: 'rrm_exit' });
  await b;
  assert.deepEqual(counts(), before);
});
