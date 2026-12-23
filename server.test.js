import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raimy-'));
const R = 'a'.repeat(32); let p, base;
before(async () => {
  p = spawn(process.execPath, ['server.js'], { env: { ...process.env, PORT: '0', DATA_DIR: dir } });
  base = await new Promise(ok => p.stdout.on('data', d => { const m = String(d).match(/http:\S+/); if (m) ok(m[0]); }));
});
after(() => { p.kill(); fs.rmSync(dir, { recursive: true, force: true }); });
const post = (a, b) => fetch(`${base}/api/r/${R}/${a}`, { method: 'POST', body: JSON.stringify(b) });
async function events(ms) {
  const c = new AbortController(); let s = ''; setTimeout(() => c.abort(), ms);
  try { const r = await fetch(`${base}/api/r/${R}/events`, { signal: c.signal }); for await (const x of r.body) s += Buffer.from(x); } catch {}
  return s;
}
test('送ったものが、つなぎ直しても届く', async () => {
  assert.equal((await post('send', { id: 'message-1', to: 'parent', body: 'xxx' })).status, 200);
  assert.match(await events(300), /message-1/);
});
test('予約は時間になったら届き、取り消したら届かない', async () => {
  await post('later', { id: 'later-ok-1', to: 'parent', at: Date.now() + 500, body: 'x' });
  await post('later', { id: 'later-cancel', to: 'parent', at: Date.now() + 500, body: 'x' });
  await fetch(`${base}/api/r/${R}/later?id=later-cancel`, { method: 'DELETE' });
  const s = await events(2500);
  assert.match(s, /later-ok-1/); assert.doesNotMatch(s, /later-cancel/);
});
test('変な入力とフォルダの外は断る', async () => {
  assert.equal((await post('send', { id: 'x' })).status, 400);
  assert.equal((await post('send', { id: 'message-2', body: 'x'.repeat(9000) })).status, 413);
  assert.equal((await post('sub', { role: 'parent', sub: { endpoint: 'https://127.0.0.1/', keys: { p256dh: 'a', auth: 'b' } } })).status, 400);
  assert.equal((await fetch(`${base}/..%2fserver.js`)).status, 404);
  assert.equal((await fetch(`${base}/..%2fdata%2fvapid.json`)).status, 404);
});
test('SSEが使えなくても、続きだけ取りにいける', async () => {
  const get = q => fetch(`${base}/api/r/${R}/msgs?${q}`).then(r => r.json());
  await post('send', { id: 'poll-msg-1', to: 'parent', body: 'x' });
  const a = await get('after=0'); assert.ok(a.msgs.some(m => m.id === 'poll-msg-1'));
  await post('send', { id: 'poll-msg-1', to: 'parent', body: 'x' });   // 同じものの送り直しは増えない
  assert.equal((await get(`after=${a.seq}&gen=${a.gen}`)).msgs.length, 0);
  assert.ok((await get(`after=${a.seq}&gen=other`)).msgs.length > 0);
});
test('送るときに予約を入れかえる。両方の時刻をすぎたら到着のお知らせだけ', async () => {
  const x = (id, ms) => ({ id, to: 'parent', body: 'x', in: ms });
  await post('send', { id: 'go-trip-0001', body: 'x', later: [x('remind-trip0001', 300), x('due-trip0001', 300)] });
  await post('send', { id: 'go-trip-0002', body: 'x', later: [x('remind-trip0002', 0), x('due-trip0002', 0)] });
  const s = await events(2500);
  assert.match(s, /due-trip0002/); assert.doesNotMatch(s, /remind-trip0002|trip0001"/);
  assert.equal((await post('send', { id: 'go-trip-0003', body: 'x', later: [{ id: 'bad' }] })).status, 400);
});
test('音声は一部だけの取り出し（Range）に応じる', async () => {
  const r = await fetch(`${base}/reimi-c.wav`, { headers: { Range: 'bytes=0-1' } });
  assert.equal(r.status, 206); assert.equal((await r.arrayBuffer()).byteLength, 2); assert.match(r.headers.get('content-range'), /^bytes 0-1\/\d+$/);
});
