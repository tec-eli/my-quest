// Request engine. Uses Node's http/https instead of fetch to avoid browser
// restrictions: no CORS, bodies on GET and any header allowed.
import http from 'node:http';
import https from 'node:https';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import pkg from '../package.json' with { type: 'json' };

const MAX_REDIRECTS = 10;
const MAX_BODY_BYTES = 50 * 1024 * 1024;
const IDLE_TIMEOUT_MS = 60_000;

const gunzip = promisify(zlib.gunzip);
const inflate = promisify(zlib.inflate);
const inflateRaw = promisify(zlib.inflateRaw);
const brotli = promisify(zlib.brotliDecompress);

const DEFAULT_CONTENT_TYPE = {
  json: 'application/json',
  text: 'text/plain; charset=utf-8',
  form: 'application/x-www-form-urlencoded',
};

const ERROR_MESSAGES = {
  ECONNREFUSED: 'Connection refused. Is the server running on that port?',
  ENOTFOUND: 'Host not found. Check the URL or your connection.',
  EAI_AGAIN: 'Could not resolve the host (DNS lookup failed).',
  ECONNRESET: 'The server closed the connection.',
  ETIMEDOUT: 'Timed out while connecting.',
  DEPTH_ZERO_SELF_SIGNED_CERT: 'The server SSL certificate is self-signed.',
  SELF_SIGNED_CERT_IN_CHAIN: 'The SSL certificate chain includes a self-signed certificate.',
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'Could not verify the server SSL certificate.',
  CERT_HAS_EXPIRED: 'The server SSL certificate has expired.',
  ERR_TLS_CERT_ALTNAME_INVALID: 'The SSL certificate does not match that host.',
  ERR_INVALID_CHAR: 'A header contains characters that are not allowed.',
  ERR_INVALID_HTTP_TOKEN: 'A header has an invalid name.',
  ERR_BUFFER_TOO_LARGE: 'The response exceeds the 50 MB limit once decompressed.',
};

export function describeError(err) {
  const friendly = ERROR_MESSAGES[err.code];
  if (friendly) return `${friendly} (${err.code})`;
  return err.message || err.code || 'Unknown error';
}

export function normalizeUrl(raw) {
  const text = (raw ?? '').trim();
  if (!text) throw new Error('The URL is missing.');
  const withScheme = /^[a-z][a-z\d+.-]*:\/\//i.test(text) ? text : `http://${text}`;
  let url;
  try {
    url = new URL(withScheme);
  } catch {
    throw new Error(`Invalid URL: ${text}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`Only http and https are supported, not "${url.protocol}".`);
  }
  return url;
}

const activeRows = (rows) => (rows ?? []).filter((r) => r.on && r.key.trim());

/** Turns a saved request (UI format) into what goes over the wire. */
export function buildRequest(request) {
  const url = normalizeUrl(request.url);

  // lowercase name -> [original name, value | repeated values]
  const headers = new Map();
  for (const { key, value } of activeRows(request.headers)) {
    const name = key.trim();
    const existing = headers.get(name.toLowerCase());
    if (existing) existing[1] = [].concat(existing[1], value);
    else headers.set(name.toLowerCase(), [name, value]);
  }
  const setDefault = (name, value) => {
    if (!headers.has(name.toLowerCase())) headers.set(name.toLowerCase(), [name, value]);
  };

  const { type: bodyType = 'none', text = '', form } = request.body ?? {};
  let body = null;
  if (bodyType === 'form') {
    body = Buffer.from(
      new URLSearchParams(activeRows(form).map((r) => [r.key.trim(), r.value])).toString(),
    );
  } else if (bodyType !== 'none') {
    body = Buffer.from(text, 'utf8');
  }
  if (body) {
    setDefault('Content-Type', DEFAULT_CONTENT_TYPE[bodyType]);
    setDefault('Content-Length', String(body.length));
  }

  const auth = request.auth ?? {};
  if (auth.type === 'bearer' && auth.token) {
    setDefault('Authorization', `Bearer ${auth.token.trim()}`);
  } else if (auth.type === 'basic') {
    const credentials = Buffer.from(`${auth.user ?? ''}:${auth.pass ?? ''}`, 'utf8');
    setDefault('Authorization', `Basic ${credentials.toString('base64')}`);
  }

  setDefault('Accept', '*/*');
  setDefault('Accept-Encoding', 'gzip, deflate, br');
  setDefault('User-Agent', `my-quest/${pkg.version}`);

  return { url, method: request.method, headers, body };
}

function exchange({ url, method, headers, body }, signal) {
  return new Promise((resolve, reject) => {
    const transport = url.protocol === 'https:' ? https : http;
    const req = transport.request(
      url,
      { method, headers: Object.fromEntries(headers.values()), signal },
      (res) => {
        const chunks = [];
        let size = 0;
        res.on('data', (chunk) => {
          size += chunk.length;
          if (size > MAX_BODY_BYTES) {
            req.destroy(new Error('The response exceeds the 50 MB limit.'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => resolve({ res, raw: Buffer.concat(chunks) }));
        res.on('error', reject);
      },
    );
    req.setTimeout(IDLE_TIMEOUT_MS, () =>
      req.destroy(new Error('The server did not respond within 60 seconds.')),
    );
    // Without this listener a "101 Switching Protocols" reply never settles.
    req.on('upgrade', (res, socket) => {
      socket.destroy();
      resolve({ res, raw: Buffer.alloc(0) });
    });
    req.on('error', reject);
    req.end(body ?? undefined);
  });
}

function followRedirect(current, status, location) {
  const url = normalizeUrl(new URL(location, current.url).href);
  const headers = new Map(current.headers);
  let { method, body } = current;

  const becomesGet =
    (status === 303 && method !== 'HEAD') ||
    ((status === 301 || status === 302) && method === 'POST');
  if (becomesGet) {
    method = 'GET';
    body = null;
    headers.delete('content-type');
    headers.delete('content-length');
  }
  // Never leak credentials to another origin.
  if (url.origin !== current.url.origin) {
    for (const name of ['authorization', 'proxy-authorization', 'cookie', 'host']) {
      headers.delete(name);
    }
  }
  return { url, method, headers, body };
}

async function decompress(buffer, encodingHeader) {
  const encodings = (encodingHeader ?? '')
    .toLowerCase()
    .split(',')
    .map((e) => e.trim())
    .filter(Boolean)
    .reverse();
  const limit = { maxOutputLength: MAX_BODY_BYTES };
  let out = buffer;
  for (const encoding of encodings) {
    if (!out.length) break;
    if (encoding === 'gzip' || encoding === 'x-gzip') out = await gunzip(out, limit);
    else if (encoding === 'br') out = await brotli(out, limit);
    else if (encoding === 'deflate') {
      // Some servers send "raw" deflate, without the zlib header.
      const zlibWrapped =
        out.length > 1 && (out[0] & 0x0f) === 8 && out.readUInt16BE(0) % 31 === 0;
      out = await (zlibWrapped ? inflate : inflateRaw)(out, limit);
    } else break;
  }
  return out;
}

function decodeBody(buffer, contentType = '') {
  const isMedia = /^(image\/(?!svg)|audio\/|video\/|font\/|application\/(pdf|zip|octet-stream))/i.test(contentType);
  const charset = /charset="?([^\s;"]+)/i.exec(contentType)?.[1];
  const hasNul = !charset && buffer.subarray(0, 8192).includes(0);
  if (buffer.length && (isMedia || hasNul)) {
    return { encoding: 'base64', body: buffer.toString('base64') };
  }
  let decoder;
  try {
    decoder = new TextDecoder(charset ?? 'utf-8');
  } catch {
    decoder = new TextDecoder('utf-8');
  }
  return { encoding: 'utf8', body: decoder.decode(buffer) };
}

function headerPairs(rawHeaders) {
  const pairs = [];
  for (let i = 0; i < rawHeaders.length; i += 2) pairs.push([rawHeaders[i], rawHeaders[i + 1]]);
  return pairs;
}

export async function sendRequest(request, { signal } = {}) {
  let current = buildRequest(request);
  const startedAt = performance.now();
  let redirects = 0;

  for (;;) {
    const { res, raw } = await exchange(current, signal);
    const { location } = res.headers;
    if ([301, 302, 303, 307, 308].includes(res.statusCode) && location) {
      if (++redirects > MAX_REDIRECTS) throw new Error('Too many redirects.');
      current = followRedirect(current, res.statusCode, location);
      continue;
    }

    const timeMs = Math.round(performance.now() - startedAt);
    const data = await decompress(raw, res.headers['content-encoding']);
    return {
      status: res.statusCode,
      statusText: res.statusMessage || http.STATUS_CODES[res.statusCode] || '',
      headers: headerPairs(res.rawHeaders),
      contentType: res.headers['content-type'] ?? '',
      timeMs,
      size: data.length,
      url: current.url.href,
      redirects,
      ...decodeBody(data, res.headers['content-type']),
    };
  }
}
