import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { paramsFromUrl, urlWithParams, formatJson } from '../renderer/lib.js';
import { createStore } from '../src/store.js';

const format = (text) => formatJson(text)?.map(([t]) => t).join('') ?? null;

test('URL to params and back, keeping disabled rows and the hash', () => {
  const off = { on: false, key: 'debug', value: '1' };
  const params = paramsFromUrl('http://x.com/a?q=a%26b&n=100%25#end', [off, { on: true, key: 'old', value: '' }]);
  assert.deepEqual(params, [
    { on: true, key: 'q', value: 'a&b' },
    { on: true, key: 'n', value: '100%' },
    off,
  ]);
  assert.equal(urlWithParams('http://x.com/a?other=1#end', params), 'http://x.com/a?q=a%26b&n=100%25#end');
});

test('a stray % in the URL does not break anything', () => {
  assert.equal(paramsFromUrl('x.com?a=50%')[0].value, '50%');
});

test('formatJson indents like JSON.stringify', () => {
  const value = { a: [1, -2.5e3, { b: null }], empty: {}, list: [], s: 'with "quotes", {braces} and \\', t: true };
  assert.equal(format(JSON.stringify(value)), JSON.stringify(value, null, 2));
  assert.equal(format(JSON.stringify(value, null, 4)), JSON.stringify(value, null, 2));
});

test('formatJson does not round large numbers', () => {
  assert.equal(format('{"id":12345678901234567890}'), '{\n  "id": 12345678901234567890\n}');
  assert.equal(format('{bad}'), null);
});

test('store: saves, reloads and sets a damaged file aside', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'my-quest-'));
  t.after(() => fs.rm(dir, { recursive: true }));
  const store = createStore(path.join(dir, 'data'));
  assert.deepEqual((await store.load()).collections, []);

  await Promise.all([store.save([{ id: '1' }]), store.save([{ id: '2' }])]);
  assert.deepEqual((await store.load()).collections, [{ id: '2' }]);

  await fs.writeFile(store.file, '{broken');
  const { collections, warning } = await store.load();
  assert.deepEqual(collections, []);
  assert.match(warning, /copy/);
  const [backup] = await fs.readdir(path.dirname(store.file));
  assert.equal(await fs.readFile(path.join(dir, 'data', backup), 'utf8'), '{broken');
});
