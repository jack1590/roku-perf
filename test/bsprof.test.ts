import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { captureBsprof } from '../src/bsprof.js';

/** A fake device: streams chunks on 8090 until Home is pressed on 8060 (if homeEndsStream). */
async function fakeDevice(opts: { status?: number; homeEndsStream?: boolean } = {}) {
  let open: http.ServerResponse | undefined;
  let timer: NodeJS.Timeout | undefined;
  const keys: string[] = [];
  const server = http.createServer((req, res) => {
    if (req.url === '/bsprof/channel.bsprof-status') {
      res.writeHead(opts.status ?? 200);
      if ((opts.status ?? 200) !== 200) return res.end();
      open = res;
      res.write(Buffer.from('BSPROF'));
      timer = setInterval(() => res.write(Buffer.alloc(64, 1)), 20);
      res.on('close', () => clearInterval(timer));
    } else if (req.url?.startsWith('/keypress/')) {
      keys.push(req.url.slice('/keypress/'.length));
      res.end();
      if (opts.homeEndsStream !== false) { clearInterval(timer); open?.end(); }
    } else {
      res.writeHead(404).end();
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  return {
    target: { host: '127.0.0.1', profilerPort: port, ecpPort: port },
    keys,
    close: () => { clearInterval(timer); server.closeAllConnections(); server.close(); },
  };
}

const outFile = () => path.join(mkdtempSync(path.join(tmpdir(), 'roku-perf-')), 'run.bsprof');

test('captures until the duration, presses Home, and ends when the device closes the stream', async () => {
  const dev = await fakeDevice();
  try {
    const out = outFile();
    const r = await captureBsprof({ target: dev.target, out, seconds: 0.2 });
    assert.equal(r.endedBy, 'device');
    assert.deepEqual(dev.keys, ['Home']);
    assert.equal(r.path, out);
    const bytes = readFileSync(out);
    assert.equal(r.bytes, bytes.length);
    assert.equal(bytes.subarray(0, 6).toString(), 'BSPROF');
  } finally { dev.close(); }
});

test('forces the stream closed when the device ignores Home', async () => {
  const dev = await fakeDevice({ homeEndsStream: false });
  try {
    const r = await captureBsprof({ target: dev.target, out: outFile(), seconds: 0.1, closeTimeoutMs: 150 });
    assert.equal(r.endedBy, 'forced');
    assert.ok(r.bytes > 6);
  } finally { dev.close(); }
});

test('exitChannel:false cuts the stream without pressing Home', async () => {
  const dev = await fakeDevice();
  try {
    const r = await captureBsprof({ target: dev.target, out: outFile(), seconds: 0.1, exitChannel: false });
    assert.equal(r.endedBy, 'cut');
    assert.deepEqual(dev.keys, []);
  } finally { dev.close(); }
});

test('a non-200 answer is a stream_http error naming the manifest keys', async () => {
  const dev = await fakeDevice({ status: 404 });
  try {
    await assert.rejects(captureBsprof({ target: dev.target, out: outFile(), seconds: 1 }), (e: any) => {
      assert.equal(e.code, 'stream_http');
      assert.match(e.message, /bsprof_data_dest=network/);
      return true;
    });
  } finally { dev.close(); }
});

test('an unreachable device is a connect error', async () => {
  await assert.rejects(
    captureBsprof({ target: { host: '127.0.0.1', profilerPort: 9 }, out: outFile(), seconds: 1, connectTimeoutMs: 2000 }),
    { code: 'connect' },
  );
});

test('rejects a non-positive duration', async () => {
  await assert.rejects(captureBsprof({ target: { host: '127.0.0.1' }, out: outFile(), seconds: 0 }), { code: 'bad_option' });
});
