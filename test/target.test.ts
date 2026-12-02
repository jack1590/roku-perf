import { test } from 'node:test';
import assert from 'node:assert/strict';
import { portUrl, keyUrl, authHeaders } from '../src/target.js';

const rce = { instanceUrl: 'https://device.rce.roku.com/instance/abc/', token: 't0k' };

test('LAN target maps ports directly', () => {
  assert.equal(portUrl({ host: '192.168.1.5' }, 8090, 'bsprof/x').href, 'http://192.168.1.5:8090/bsprof/x');
  assert.equal(keyUrl({ host: '192.168.1.5' }, 'Home').href, 'http://192.168.1.5:8060/keypress/Home');
  assert.deepEqual(authHeaders({ host: '192.168.1.5' }, portUrl({ host: '192.168.1.5' }, 8090, 'a')), {});
});

test('LAN target honours port overrides (port forwarding)', () => {
  const t = { host: '127.0.0.1', profilerPort: 18090, ecpPort: 18060 };
  assert.equal(portUrl(t, 8090, 'a').href, 'http://127.0.0.1:18090/a');
  assert.equal(keyUrl(t, 'Home').href, 'http://127.0.0.1:18060/keypress/Home');
});

test('RCE target goes through the port proxy and Instance API keypress', () => {
  assert.equal(
    portUrl(rce, 8090, 'bsprof/channel.bsprof-status').href,
    'https://device.rce.roku.com/instance/abc/api/v0/ports/8090/http/bsprof/channel.bsprof-status',
  );
  assert.equal(keyUrl(rce, 'Home').href, 'https://device.rce.roku.com/instance/abc/api/v0/input/keypress/Home');
  assert.deepEqual(authHeaders(rce, portUrl(rce, 8090, 'a')), { Authorization: 'Bearer t0k' });
});

test('the token is never sent outside rce.roku.com over https', () => {
  for (const instanceUrl of ['http://device.rce.roku.com/instance/a', 'https://rce.roku.com.evil.com/i', 'https://device.rce.roku.com:8443/i']) {
    const t = { instanceUrl, token: 't0k' };
    assert.throws(() => authHeaders(t, portUrl(t, 8090, 'a')));
  }
});

test('paths cannot escape their prefix', () => {
  assert.throws(() => portUrl(rce, 8090, '../../api/v1/devices'), { code: 'bad_path' });
  assert.throws(() => keyUrl(rce, '%2e%2e/x'), { code: 'bad_path' });
  assert.throws(() => portUrl(rce, 8090, 'a/%E0'), { code: 'bad_path' });
});
