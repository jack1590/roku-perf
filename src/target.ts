import { assertTokenUrl } from 'roku-rce';
import { PerfError } from './errors.js';

/** A Roku on the LAN. Port overrides are for port-forwarded devices and tests. */
export interface LanTarget {
  host: string;
  profilerPort?: number;
  ecpPort?: number;
}

/**
 * A running Roku Cloud Emulator device: its Instance API URL (`running_device.instance_api_url`
 * from roku-rce) and the RCE API token. The token is only ever sent to https rce.roku.com hosts.
 */
export interface RceTarget {
  instanceUrl: string;
  token: string;
}

export type RokuTarget = LanTarget | RceTarget;

export const isRce = (t: RokuTarget): t is RceTarget => 'instanceUrl' in t;

const PORT_DEFAULTS: Record<number, keyof LanTarget> = { 8090: 'profilerPort', 8060: 'ecpPort' };

function safePath(p: string): string {
  const segments = p.split('/');
  const decode = (s: string) => {
    try { return decodeURIComponent(s); } catch { throw new PerfError('bad_path', `malformed percent-encoding in path: ${p}`); }
  };
  if (segments.some((s) => { const d = decode(s); return d === '.' || d === '..' || d.includes('/') || d.includes('\\'); })) {
    throw new PerfError('bad_path', `path must not contain . or .. segments: ${p}`);
  }
  return p.replace(/^\/+/, '');
}

const instanceBase = (t: RceTarget) => t.instanceUrl.replace(/\/+$/, '');

/** HTTP URL of a device port: direct on the LAN, through RCE's port proxy on a Cloud Emulator. */
export function portUrl(target: RokuTarget, port: number, path: string): URL {
  const p = safePath(path);
  if (isRce(target)) return new URL(`${instanceBase(target)}/api/v0/ports/${port}/http/${p}`);
  const key = PORT_DEFAULTS[port];
  const actual = (key && (target[key] as number | undefined)) ?? port;
  return new URL(`http://${target.host}:${actual}/${p}`);
}

/** Remote key press: ECP on the LAN, the Instance API on RCE (ECP keypress is 403 in Limited mode). */
export function keyUrl(target: RokuTarget, key: string): URL {
  const lit = /^Lit_(.)$/su.exec(key);
  if (!lit && !/^[A-Za-z0-9_]+$/.test(key)) throw new PerfError('bad_path', `not a Roku key name: ${key}`);
  const k = lit ? `Lit_${encodeURIComponent(lit[1])}` : key;
  if (isRce(target)) return new URL(`${instanceBase(target)}/api/v0/input/keypress/${k}`);
  return new URL(`http://${target.host}:${target.ecpPort ?? 8060}/keypress/${k}`);
}

/** Headers for a request to `url`. Throws before a token could reach a host outside rce.roku.com. */
export function authHeaders(target: RokuTarget, url: URL): Record<string, string> {
  if (!isRce(target)) return {};
  assertTokenUrl(url);
  return { Authorization: `Bearer ${target.token}` };
}
