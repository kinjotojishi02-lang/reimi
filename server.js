// レイミーの中継サーバー。
// 中身は端末側で暗号化されているので、ここでは読めない。預かって、届けて、24時間で消すだけ。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import * as webpush from 'web-push';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, 'public');
const DATA = process.env.DATA_DIR || path.join(ROOT, 'data');
const PORT = Number(process.env.PORT ?? 8080);
const KEEP_MS = 24 * 3600e3;
const MAX_BODY = 8192, MAX_MSGS = 200, MAX_SUBS = 10, MAX_ROOMS = 5000;

fs.mkdirSync(DATA, { recursive: true });
const read = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(DATA, f), 'utf8')); } catch { return d; } };
const write = (f, v) => {
  const p = path.join(DATA, f);
  fs.writeFileSync(p + '.tmp', JSON.stringify(v), { mode: 0o600 });
  fs.renameSync(p + '.tmp', p);
};

// プッシュ通知の鍵。環境変数がなければ自動で作って data/ に置く（公開フォルダには入れない）
let vapid = process.env.VAPID_PUBLIC && process.env.VAPID_PRIVATE
  ? { publicKey: process.env.VAPID_PUBLIC, privateKey: process.env.VAPID_PRIVATE } : read('vapid.json', null);
if (!vapid) { vapid = webpush.generateVAPIDKeys(); write('vapid.json', vapid); }
const SUBJECT = process.env.VAPID_SUBJECT || 'https://example.com';

// rooms: { [room]: { gen, seq, msgs:[{id,seq,at,to,body}], later:[{id,at,to,body}], subs:[{sub,role}] } }
// seq は届いた順の番号、gen は部屋を作り直したことを端末が見分けるための印
const rooms = new Map(Object.entries(read('rooms.json', {})));
const streams = new Map();
let dirty = false;
const save = () => { dirty = true; };
const flush = () => { if (dirty) { dirty = false; write('rooms.json', Object.fromEntries(rooms)); } };

function room(id) {
  if (!rooms.has(id)) {
    if (rooms.size >= MAX_ROOMS) return null;
    rooms.set(id, { gen: randomUUID(), seq: 0, msgs: [], later: [], subs: [] });
  }
  return rooms.get(id);
}

// 知らないURLに送らされないよう、ブラウザ各社のプッシュ用サーバーだけ許可
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /\.push\.apple\.com$/, /\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/];
function okSub(s) {
  try {
    const u = new URL(s.endpoint);
    return u.protocol === 'https:' && !u.port && PUSH_HOSTS.some(r => r.test(u.hostname))
      && typeof s.keys.p256dh === 'string' && typeof s.keys.auth === 'string';
  } catch { return false; }
}

const sse = (r, msg) => `data: ${JSON.stringify({ gen: r.gen, msgs: [msg] })}\n\n`;
function publish(id, msg) {
  const r = room(id);
  if (!r) return;
  msg = { ...msg, seq: ++r.seq, at: Date.now() };
  r.msgs = r.msgs.filter(m => m.id !== msg.id).concat(msg).slice(-MAX_MSGS);
  save();
  for (const res of streams.get(id) || []) res.write(sse(r, msg));
  for (const s of r.subs) {
    if (!msg.to || s.role !== msg.to) continue;
    webpush.sendNotification(s.sub, JSON.stringify(msg), {
      TTL: 3600, urgency: 'high', vapidDetails: { subject: SUBJECT, ...vapid },
    }).catch(e => {
      if (e.statusCode === 404 || e.statusCode === 410) { r.subs = r.subs.filter(x => x !== s); save(); }
      else console.error('push failed', e.statusCode || e.message);
    });
  }
}

// 予約しておいたお知らせ（到着30分前 remind- と、到着時刻 due-）を届ける ＋ 古いものを消す
const timer = setInterval(() => {
  const now = Date.now();
  for (const [id, r] of rooms) {
    const due = r.later.filter(m => m.at <= now);
    if (due.length) { r.later = r.later.filter(m => m.at > now); save(); }
    // 両方の時刻をすぎていたら、到着時刻のほうだけ届ける
    for (const m of due) if (!(m.id.startsWith('remind-') && due.some(x => x.id === 'due-' + m.id.slice(7)))) publish(id, m);
    const kept = r.msgs.filter(m => now - m.at < KEEP_MS);
    if (kept.length !== r.msgs.length) { r.msgs = kept; save(); }
    if (!r.msgs.length && !r.later.length && !r.subs.length && !streams.get(id)?.size) { rooms.delete(id); save(); }
  }
  flush();
}, 1000);
const ping = setInterval(() => { for (const set of streams.values()) for (const res of set) res.write(': ping\n\n'); }, 20000);

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.wav': 'audio/wav', '.svg': 'image/svg+xml' };
const HEAD = { 'X-Content-Type-Options': 'nosniff', 
  // OpenStreetMap は Referer がないと地図を返さない。家族の鍵は URL の # の後ろなので、Referer には入らない
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://tile.openstreetmap.org; frame-ancestors 'self'; base-uri 'none'; form-action 'self'" };
const json = (res, code, v) => { res.writeHead(code, { ...HEAD, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(v)); };

async function body(req) {
  let s = '';
  req.setEncoding('utf8');
  for await (const c of req) { s += c; if (s.length > MAX_BODY) throw Object.assign(new Error('too large'), { code: 413 }); }
  try { return JSON.parse(s); } catch { throw Object.assign(new Error('bad json'), { code: 400 }); }
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/api/key') return json(res, 200, { key: vapid.publicKey });
    const m = url.pathname.match(/^\/api\/r\/([a-f0-9]{32})\/(events|msgs|send|later|sub)$/);
    if (m) return await api(req, res, url, m[1], m[2]);
    if (url.pathname.startsWith('/api/')) return json(res, 404, { error: 'not found' });

    if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'method' });
    const rel = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
    const file = path.join(PUBLIC, rel);
    if (!file.startsWith(PUBLIC + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return json(res, 404, { error: 'not found' });
    const size = fs.statSync(file).size, head = { ...HEAD, 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'Accept-Ranges': 'bytes' };
    // iPhone の Safari は、音声ファイルを Range（一部だけ）で取りにくる
    const g = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || ''), start = g ? +g[1] : 0, end = g && g[2] ? Math.min(+g[2], size - 1) : size - 1;
    if (g && start > end) { res.writeHead(416, { ...head, 'Content-Range': `bytes */${size}` }); return res.end(); }
    res.writeHead(g ? 206 : 200, { ...head, 'Content-Length': end - start + 1, ...(g && { 'Content-Range': `bytes ${start}-${end}/${size}` }) });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file, { start, end }).pipe(res);
  } catch (e) {
    if (!res.headersSent) json(res, e.code >= 400 && e.code < 500 ? e.code : e instanceof URIError ? 400 : 500, { error: 'error' });
    else res.end();
  }
});

async function api(req, res, url, id, action) {
  const r = room(id);
  if (!r) return json(res, 503, { error: 'full' });
  if (action === 'events' && req.method === 'GET') {
    res.writeHead(200, { ...HEAD, 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' });
    res.write('retry: 2000\n\n');
    for (const msg of r.msgs) res.write(sse(r, msg));
    res.write('event: ready\ndata: 1\n\n');
    if (!streams.has(id)) streams.set(id, new Set());
    streams.get(id).add(res);
    req.on('close', () => { streams.get(id)?.delete(res); if (!streams.get(id)?.size) streams.delete(id); });
    return;
  }
  // SSE が使えないとき用。前に受け取った番号より後のものだけ返す
  if (action === 'msgs' && req.method === 'GET') {
    const after = url.searchParams.get('gen') === r.gen ? Number(url.searchParams.get('after')) || 0 : 0;
    return json(res, 200, { gen: r.gen, seq: r.seq, msgs: r.msgs.filter(m => m.seq > after) });
  }
  const valid = b => b && /^[\w-]{8,64}$/.test(b.id) && typeof b.body === 'string' && ['parent', 'child', undefined].includes(b.to);
  if (action === 'send' && req.method === 'POST') {
    const b = await body(req);
    // later がついていたら、この部屋の予約をまるごと入れかえる（空なら全部取り消し）。in は何ミリ秒後か
    const okLater = b?.later === undefined || (Array.isArray(b.later) && b.later.length <= 5 && b.later.every(x => valid(x) && x.in < KEEP_MS));
    if (!valid(b) || !okLater) return json(res, 400, { error: 'bad message' });
    if (r.msgs.some(m => m.id === b.id)) return json(res, 200, { ok: true });   // 送り直しで二重に届けない
    if (b.later) r.later = b.later.filter(x => !(x.id.startsWith('remind-') && r.msgs.some(m => m.id === x.id)))
      .map(x => ({ id: x.id, at: Date.now() + Math.max(0, x.in), to: x.to, body: x.body }));
    publish(id, { id: b.id, to: b.to, body: b.body });
    return json(res, 200, { ok: true });
  }
  if (action === 'later' && req.method === 'POST') {
    const b = await body(req);
    if (!valid(b) || !(b.at > Date.now() - 60e3 && b.at < Date.now() + KEEP_MS)) return json(res, 400, { error: 'bad message' });
    r.later = r.later.filter(x => x.id !== b.id).concat({ id: b.id, at: b.at, to: b.to, body: b.body }).slice(-20);
    save();
    return json(res, 200, { ok: true });
  }
  if (action === 'later' && req.method === 'DELETE') {
    r.later = r.later.filter(x => x.id !== url.searchParams.get('id')); save();
    return json(res, 200, { ok: true });
  }
  if (action === 'sub' && req.method === 'POST') {
    const b = await body(req);
    if (!b || !okSub(b.sub || {}) || !['parent', 'child'].includes(b.role)) return json(res, 400, { error: 'bad subscription' });
    r.subs = r.subs.filter(s => s.sub.endpoint !== b.sub.endpoint)
      .concat({ role: b.role, sub: { endpoint: b.sub.endpoint, keys: { p256dh: b.sub.keys.p256dh, auth: b.sub.keys.auth } } }).slice(-MAX_SUBS);
    save();
    return json(res, 200, { ok: true });
  }
  return json(res, 405, { error: 'method' });
}

server.listen(PORT, () => console.log(`レイミー起動: http://localhost:${server.address().port}`));
const stop = () => { clearInterval(timer); clearInterval(ping); flush(); process.exit(0); };
process.on('SIGTERM', stop); process.on('SIGINT', stop);
