import http from 'node:http';
import https from 'node:https';
import { PerfError } from './errors.js';
import { authHeaders, type RokuTarget } from './target.js';

export interface SendOptions {
  method?: 'GET' | 'POST';
  /** Time to get response headers; the body may stream for longer. */
  timeoutMs?: number;
}

/**
 * One request, no redirects followed (node's http never follows them), token attached only for
 * an allowed RCE URL. Resolves with the response once headers arrive; the caller owns the body.
 */
export function send(target: RokuTarget, url: URL, options: SendOptions = {}): Promise<http.IncomingMessage> {
  const headers = authHeaders(target, url);
  const lib = url.protocol === 'https:' ? https : http;
  const timeoutMs = options.timeoutMs ?? 10_000;
  return new Promise((resolve, reject) => {
    const req = lib.request(url, { method: options.method ?? 'GET', headers, agent: false }, (res) => {
      clearTimeout(timer);
      resolve(res);
    });
    const timer = setTimeout(() => req.destroy(new Error(`no response within ${timeoutMs} ms`)), timeoutMs);
    req.on('error', (e) => {
      clearTimeout(timer);
      reject(new PerfError('connect', `cannot reach ${url.origin}: ${e.message}`, { cause: e }));
    });
    req.end();
  });
}

/** Sends and drains; returns the status code, or 0 when the request failed. */
export async function sendStatus(target: RokuTarget, url: URL, options: SendOptions = {}): Promise<number> {
  try {
    const res = await send(target, url, options);
    res.resume();
    return res.statusCode ?? 0;
  } catch {
    return 0;
  }
}
