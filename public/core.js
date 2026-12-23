// 画面と Service Worker の両方で使う部分：暗号化と、端末の中の小さな保存場所
(() => {
  const enc = new TextEncoder(), dec = new TextDecoder();
  const b64 = u => { let s = ''; for (const x of u) s += String.fromCharCode(x); return btoa(s); };
  const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  const hash = async s => new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s)));
  const hex = u => [...u].map(x => x.toString(16).padStart(2, '0')).join('');
  const cache = {};
  // 家族の合言葉から「部屋の番号」と「鍵」を別々に作る。サーバーに渡るのは部屋の番号だけ
  const keys = secret => cache[secret] ||= (async () => ({
    room: hex(await hash('raimy-room:' + secret)).slice(0, 32),
    key: await crypto.subtle.importKey('raw', await hash('raimy-key:' + secret), 'AES-GCM', false, ['encrypt', 'decrypt']),
  }))();
  async function seal(secret, obj) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, (await keys(secret)).key, enc.encode(JSON.stringify(obj))));
    const out = new Uint8Array(12 + ct.length); out.set(iv); out.set(ct, 12);
    return b64(out);
  }
  async function open(secret, body) {
    const u = unb64(body);
    return JSON.parse(dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: u.slice(0, 12) }, (await keys(secret)).key, u.slice(12))));
  }
  const newSecret = () => hex(crypto.getRandomValues(new Uint8Array(16)));
  const hm = t => new Date(t).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Tokyo' });

  // 通知に出す言葉。at はサーバーが届けた時刻（遅れて届いても「あと何分」が合うように使う）
  function words(m, at = Date.now()) {
    switch (m.t) {
      case 'go': return [`${m.name}：今から帰る`, m.eta ? `${hm(m.eta)}ごろ着く` : '到着予定はなし'];
      case 'late': return [`${m.name}：ちょっと遅れる`, `${hm(m.eta)}ごろに変わりました`];
      case 'remind': return [`${m.name}：あと${Math.max(1, Math.ceil((m.eta - at - m.shift) / 60000))}分くらいで着くよ`, `${hm(m.eta)}ごろ着く`];
      case 'due': return ['そろそろ着く時間です', `到着予定は${hm(m.eta)}。もうすぐ玄関が開くころです`];
      case 'detour': return [`${m.name}：ちょっと寄り道して帰る`, '到着予定は取り消されました'];
      case 'ack': return [`${m.name}：${m.text}`, '返事が届きました'];
      default: return null;
    }
  }

  const db = () => new Promise((ok, ng) => {
    const r = indexedDB.open('raimy', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => ok(r.result); r.onerror = () => ng(r.error);
  });
  async function kv(mode, fn) {
    const d = await db();
    try {
      return await new Promise((ok, ng) => { const q = fn(d.transaction('kv', mode).objectStore('kv')); q.onsuccess = () => ok(q.result); q.onerror = () => ng(q.error); });
    } finally { d.close(); }
  }
  self.Raimy = { keys, seal, open, newSecret, hm, words,
    kvGet: k => kv('readonly', s => s.get(k)), kvSet: (k, v) => kv('readwrite', s => s.put(v, k)), kvDel: k => kv('readwrite', s => s.delete(k)) };
})();
