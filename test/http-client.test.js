import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import zlib from 'node:zlib';
import { sendRequest, buildRequest, describeError } from '../src/http-client.js';

let server, other, base, otherBase;

const echo = (req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({
      method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString(),
    }));
  });
};

const routes = {
  '/gzip': (_req, res) => {
    res.writeHead(200, { 'Content-Encoding': 'gzip' });
    res.end(zlib.gzipSync('héllo wörld'));
  },
  '/deflate-raw': (_req, res) => {
    res.writeHead(200, { 'Content-Encoding': 'deflate' });
    res.end(zlib.deflateRawSync('raw'));
  },
  '/latin1': (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=iso-8859-1' });
    res.end(Buffer.from('café', 'latin1'));
  },
  '/png': (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'image/png' });
    res.end(Buffer.from([0x89, 0x50, 0, 1]));
  },
  '/302': (_req, res) => res.writeHead(302, { Location: '/echo' }).end(),
  '/307': (_req, res) => res.writeHead(307, { Location: '/echo' }).end(),
  '/outside': (_req, res) => res.writeHead(302, { Location: `${otherBase}/echo` }).end(),
  '/loop': (_req, res) => res.writeHead(302, { Location: '/loop' }).end(),
  '/500': (_req, res) => res.writeHead(500).end('broken'),
  '/slow': () => {},
  '/upgrade': (req) =>
    req.socket.end('HTTP/1.1 101 Switching Protocols\r\nUpgrade: x\r\nConnection: Upgrade\r\n\r\n'),
  '/deflate-truncated': (_req, res) => {
    res.writeHead(200, { 'Content-Encoding': 'deflate' });
    res.end(Buffer.from([0x78]));
  },
  '/bomb': (_req, res) => {
    res.writeHead(200, { 'Content-Encoding': 'gzip' });
    res.end(zlib.gzipSync(Buffer.alloc(51 * 1024 * 1024)));
  },
};

const listen = (handler) => new Promise((resolve) => {
  const s = http.createServer(handler).listen(0, '127.0.0.1', () =>
    resolve([s, `http://127.0.0.1:${s.address().port}`]));
});

before(async () => {
  [server, base] = await listen((req, res) => (routes[req.url.split('?')[0]] ?? echo)(req, res));
  [other, otherBase] = await listen(echo);
});
after(() => {
  for (const s of [server, other]) {
    s.closeAllConnections();
    s.close();
  }
});

const request = (path, extra = {}) => ({ method: 'GET', url: base + path, headers: [], ...extra });
const sendEcho = async (...args) => JSON.parse((await sendRequest(request(...args))).body);

test('GET with query and headers; skips disabled ones', async () => {
  const got = await sendEcho('/echo?a=1&b=two%20three', {
    headers: [
      { on: true, key: 'X-One', value: '1' },
      { on: false, key: 'X-Two', value: '2' },
    ],
  });
  assert.equal(got.url, '/echo?a=1&b=two%20three');
  assert.equal(got.headers['x-one'], '1');
  assert.equal(got.headers['x-two'], undefined);
});

test('POST JSON with non-ASCII text sends the length in bytes', async () => {
  const text = '{"n":"wörld"}';
  const got = await sendEcho('/echo', { method: 'POST', body: { type: 'json', text } });
  assert.equal(got.body, text);
  assert.equal(got.headers['content-type'], 'application/json');
  assert.equal(got.headers['content-length'], String(Buffer.byteLength(text)));
});

test('a hand-written Content-Type takes precedence', async () => {
  const got = await sendEcho('/echo', {
    method: 'POST',
    headers: [{ on: true, key: 'content-type', value: 'application/vnd.api+json' }],
    body: { type: 'json', text: '{}' },
  });
  assert.equal(got.headers['content-type'], 'application/vnd.api+json');
});

test('urlencoded form', async () => {
  const got = await sendEcho('/echo', {
    method: 'POST',
    body: { type: 'form', form: [{ on: true, key: 'q', value: 'a&b c' }, { on: false, key: 'no', value: '1' }] },
  });
  assert.equal(got.body, 'q=a%26b+c');
});

test('bearer and basic auth', async () => {
  const bearer = await sendEcho('/echo', { auth: { type: 'bearer', token: 'abc' } });
  assert.equal(bearer.headers.authorization, 'Bearer abc');
  const basic = await sendEcho('/echo', { auth: { type: 'basic', user: 'ann', pass: 'é' } });
  assert.equal(basic.headers.authorization, `Basic ${Buffer.from('ann:é').toString('base64')}`);
});

test('decompresses and honors the charset', async () => {
  assert.equal((await sendRequest(request('/gzip'))).body, 'héllo wörld');
  assert.equal((await sendRequest(request('/deflate-raw'))).body, 'raw');
  assert.equal((await sendRequest(request('/latin1'))).body, 'café');
});

test('binary bodies are returned as base64', async () => {
  const res = await sendRequest(request('/png'));
  assert.equal(res.encoding, 'base64');
  assert.deepEqual([...Buffer.from(res.body, 'base64')], [0x89, 0x50, 0, 1]);
});

test('redirects: 302 turns POST into GET, 307 keeps it', async () => {
  const post = { method: 'POST', body: { type: 'text', text: 'x' } };
  const after302 = await sendEcho('/302', post);
  assert.deepEqual([after302.method, after302.body], ['GET', '']);
  const after307 = await sendEcho('/307', post);
  assert.deepEqual([after307.method, after307.body], ['POST', 'x']);
});

test('does not send credentials when redirected to another origin', async () => {
  const got = await sendEcho('/outside', { auth: { type: 'bearer', token: 'secret' } });
  assert.equal(got.headers.authorization, undefined);
});

test('stops endless redirects', async () => {
  await assert.rejects(sendRequest(request('/loop')), /Too many redirects/);
});

test('a 500 is a response, not an error', async () => {
  const res = await sendRequest(request('/500'));
  assert.deepEqual([res.status, res.body], [500, 'broken']);
});

test('can be cancelled', async () => {
  const controller = new AbortController();
  const pending = sendRequest(request('/slow'), { signal: controller.signal });
  setTimeout(() => controller.abort(), 30);
  await assert.rejects(pending, { name: 'AbortError' });
});

test('URLs: adds http:// and rejects unusable ones', () => {
  assert.equal(buildRequest({ method: 'GET', url: 'localhost:3000/a' }).url.href, 'http://localhost:3000/a');
  assert.throws(() => buildRequest({ method: 'GET', url: '  ' }), /URL is missing/);
  assert.throws(() => buildRequest({ method: 'GET', url: 'ftp://x.com' }), /Only http and https/);
});

test('a refused connection gives a clear message', async () => {
  const [temp, url] = await listen(echo);
  await new Promise((resolve) => temp.close(resolve));
  const err = await sendRequest({ method: 'GET', url }).catch((e) => e);
  assert.match(describeError(err), /Connection refused/);
});

test('101 Switching Protocols settles instead of hanging', { timeout: 5000 }, async () => {
  assert.equal((await sendRequest(request('/upgrade'))).status, 101);
});

test('a truncated deflate body fails with a zlib error', async () => {
  await assert.rejects(sendRequest(request('/deflate-truncated')), { code: 'Z_BUF_ERROR' });
});

test('a response that inflates past the limit gives a clear message', async () => {
  const err = await sendRequest(request('/bomb')).catch((e) => e);
  assert.match(describeError(err), /50 MB limit once decompressed/);
});
