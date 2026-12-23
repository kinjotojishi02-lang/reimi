'use strict';
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const { hm } = Raimy;
const DEMO = new URLSearchParams(location.search).has('demo');   // demo.html の中（1台で両方の画面）。端末には何も保存しない
const NAMES = { child: 'ゆうと', parent: 'ママ' };
const other = r => r === 'child' ? 'parent' : 'child';
const REMIND_MIN = 30;                                           // 到着予定の何分前に、もう一度知らせるか
const NOTE_MS = 8000;                                            // ママのホーム画面に通知が出ている時間
const uid = () => crypto.randomUUID();
const dur = m => m >= 60 ? `${Math.floor(m / 60)}時間${m % 60 ? m % 60 + '分' : ''}` : `${m}分`;

// ---- この端末の設定 ---- last は、お知らせ済みの番号（開き直しても同じお知らせを二度出さない）
const EMPTY = { secret: '', role: '', name: '', peer: '', skip: false, place: '夢洲', push: false, gen: '', last: null, unread: 0 };
let S = { ...EMPTY };
if (!DEMO) try { Object.assign(S, JSON.parse(localStorage.getItem('raimy2') || '{}')); } catch { /* 壊れていたら最初から */ }
const save = () => { if (!DEMO) localStorage.setItem('raimy2', JSON.stringify(S)); };
// ホーム画面に追加しても家族とつながったままになるよう、# の後ろ（サーバーには送られない部分）に持たせる
const saveUrl = () => { if (!DEMO) history.replaceState(null, '', S.secret ? `${location.pathname}#k=${S.secret}&r=${S.role}&n=${encodeURIComponent(S.name)}` : location.pathname); };

// ---- 届いたものから作る、今の状態 ----
let trip = null;            // いちばん新しい帰宅
let shift = 0;              // お試し用の時間送り（ミリ秒）。2台で同じ値になる
let synced = false;         // サーバーの内容を一度は受け取ったか
const now = () => Date.now() + shift;
const ended = t => !!t.eta && t.eta <= now();   // 帰宅は到着予定の時刻で終わり（着いたら玄関が開くので、連絡はいらない）
// 状態に反映する。知らせる必要のないもの（取り消し後のお知らせなど）は false
function apply(m, at) {
  if (m.t === 'reset') { trip = null; shift = 0; S.unread = 0; clearNote(); return false; }
  if (m.t === 'shift') { shift = m.shift; return false; }
  if (m.t === 'join') { if (m.role !== S.role && S.peer !== m.name) { S.peer = m.name; if (synced) toast(`${m.name}とつながりました`); } return false; }
  if (m.t === 'go') trip = { ...m, sent: m.at, state: 'going', log: [] };
  else if (!trip || m.trip !== trip.trip) return false;
  else if (m.t === 'late') { trip.eta = m.eta; trip.due = false; }
  else if (m.t === 'remind') { if (trip.state !== 'going' || trip.reminded || trip.due) return false; trip.reminded = true; }
  else if (m.t === 'due') { if (trip.state !== 'going' || m.eta !== trip.eta) return false; trip.due = true; }
  else if (m.t === 'detour') trip.state = 'detour';
  else if (m.t === 'ack') trip.reply = m;
  else return false;
  trip.log.push([m.at, Raimy.words(m, at)[0]]);
  return true;
}

// ---- 送る・届く ----
async function api(action, method, body, query = '') {
  const { room } = await Raimy.keys(S.secret);
  const r = await fetch(`/api/r/${room}/${action}${query}`, { method, body: body && JSON.stringify(body), signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error('送れませんでした');
  return r.json();
}
const seal = m => Raimy.seal(S.secret, { ...m, name: S.name });
// later を渡すと、予約してあるお知らせを全部それに入れかえる（送信と同時なので、片方だけ残ることがない）
async function send(m, { to, id = uid(), later } = {}) {
  const box = later && await Promise.all(later.map(async x => ({ id: `${x.m.t}-${x.m.trip}`, to: 'parent', in: Math.round(x.in), body: await seal(x.m) })));
  await api('send', 'POST', { id, to, body: await seal({ at: now(), ...m }), later: box });
  poll();
}
// 到着30分前と、到着時刻のお知らせ。位置は取り直さず、到着予定だけから出す
function notices(id, eta, remind, sh = shift) {
  const at = (t, when) => ({ m: { t, trip: id, eta, at: when, shift: sh }, in: when - Date.now() - sh });
  return [...(remind ? [at('remind', eta - REMIND_MIN * 60000)] : []), at('due', eta)];
}

let cur = 0, gen = '', chain = Promise.resolve();
// SSE と定期確認のどちらから来ても、番号の順に1回だけ処理する
const ingest = (g, list) => chain = chain.then(async () => {
  let news = null, changed = false;
  for (const x of list) {
    if (g !== gen) { gen = g; cur = 0; trip = null; shift = 0; if (S.gen !== g) { S.gen = g; S.last = 0; } }
    if (x.seq <= cur) continue;
    cur = x.seq; changed = true;
    let m; try { m = await Raimy.open(S.secret, x.body); } catch { continue; /* 鍵が違うものは無視 */ }
    const tell = apply(m, x.at) && (S.role === 'parent') !== (m.t === 'ack');
    if (x.seq > S.last) { S.last = x.seq; if (tell) { news = [m, x.at]; if (S.role === 'parent' && !detailOpen) S.unread++; } }
  }
  if (changed) save();
  // しばらく閉じていて一度にたくさん届いたときは、最後のものだけ知らせる
  if (news) notify(...news);
  if (changed || !synced) { synced = true; render(); }
}).catch(e => console.error(e));

let polling = false, again = false, lastPoll = 0;
async function poll() {
  if (!S.secret) return;
  if (polling) { again = true; return; }
  polling = true; lastPoll = Date.now();
  try {
    const secret = S.secret, r = await api('msgs', 'GET', null, `?after=${cur}&gen=${gen}`);
    if (secret === S.secret) {
      if (S.last === null) { S.last = r.seq; S.gen = r.gen; }   // 参加する前のものは、音を鳴らさず表示だけする
      // SSE がつながっているはずなのに届いていなかったら、つなぎ直す
      if (sse && r.gen === gen && r.msgs.some(m => m.seq > cur && Date.now() - m.at > 4000)) openStream();
      await ingest(r.gen, r.msgs);
    }
    $('#net').hidden = true;
  } catch { $('#net').hidden = false; }
  polling = false;
  if (again) { again = false; poll(); }
}
let source = null, sse = false;
async function openStream() {
  source?.close(); source = null; sse = false;
  if (!S.secret) return;
  const { room } = await Raimy.keys(S.secret), es = new EventSource(`/api/r/${room}/events`);
  source?.close(); source = es;
  es.addEventListener('ready', () => { if (source === es) sse = true; });
  es.onmessage = e => { if (source === es && S.last !== null) { const d = JSON.parse(e.data); ingest(d.gen, d.msgs); } };
  es.onerror = () => { if (source === es) sse = false; };
  // SSE を通さないサーバーでは、あきらめて2秒ごとの確認だけにする
  setTimeout(() => { if (source === es && !sse) { es.close(); source = null; } }, 5000);
}
async function connect() { await poll(); await openStream(); }
setInterval(() => { if (!document.hidden && Date.now() - lastPoll > (sse ? 10000 : 1900)) poll(); }, 500);
function wake() { if (document.hidden || !S.secret) return; connect(); stayAwake(); }
document.addEventListener('visibilitychange', wake);
addEventListener('pageshow', e => { if (e.persisted) wake(); });
addEventListener('online', wake); addEventListener('offline', () => { $('#net').hidden = false; });

// ---- お知らせと音 ----
const TONE = new Audio('reimi-c.wav'); TONE.preload = 'auto';
let soundOn = DEMO;
// iPhone は、タップの中で一度鳴らした Audio だけ、あとから自動で鳴らせる。だから同じものを使い続ける
function ring() {
  const set = ok => { if (soundOn !== ok) { soundOn = ok; render(); } };
  try { TONE.pause(); TONE.currentTime = 0; Promise.resolve(TONE.play()).then(() => set(true), e => { if (e.name !== 'AbortError') set(false); }); } catch { set(false); }
}
const line = t => [t.from, ...(ROUTES[t.place]?.pts || []), HOME];
function clearNote() { clearTimeout(notify.t); $('#notes')?.replaceChildren(); }
function notify(m, at) {
  const w = Raimy.words(m, at);
  if (S.role === 'child') return banner(...w);
  ring();
  if (detailOpen) return banner(...w);
  // ホーム画面の大きい通知。しばらくしたら消えるが、アイコンの赤い印と、アプリの中には残る
  const n = document.createElement('div'), go = m.t === 'go', r = ROUTES[m.place];
  n.className = 'bignote'; n.dataset.a = 'open'; n.setAttribute('role', 'status');
  n.innerHTML = `<div class="nh"><b>レイミー</b><span>今</span></div><div class="nt">${esc(w[0])}</div>
    <div class="${/^(go|remind|late)$/.test(m.t) && m.eta ? 'eta' : 'muted'} ${go ? '' : 'sub'}">${esc(w[1])}</div>
    ${go && m.from ? `<div class="via">📍 ${r ? r.via.join(' → ') : `${esc(m.place)} → 家`}</div><div class="mini" data-c="mini"></div>` : ''}
    <div class="${go ? 'two' : ''}">${go ? '<button class="ok ackbtn" data-ack="👍 了解">👍 了解</button>' : ''}<button data-a="open">くわしく見る</button></div>`;
  clearNote(); $('#notes').append(n);
  if (go && m.from) drawMap(n.querySelector('.mini'), line(m), true);
  notify.t = setTimeout(() => { n.classList.add('hide'); setTimeout(() => n.remove(), 400); }, NOTE_MS);
}
function pop(id, ms) { const e = $(id); e.classList.add('on'); clearTimeout(e._t); e._t = setTimeout(() => e.classList.remove('on'), ms); }
function banner(title, text) { $('#banner').innerHTML = `<b>レイミー</b><strong>${esc(title)}</strong><span>${esc(text)}</span>`; pop('#banner', 5000); }
function toast(t) { $('#toast').textContent = t; pop('#toast', 3500); }
// ママの画面は、待っている間に消えない（スリープしない）ようにする。使えない端末では何もしない
async function stayAwake() { if (S.role === 'parent' && !DEMO) try { await navigator.wakeLock?.request('screen'); } catch { /* 電池が少ないときなど */ } }

// ---- 画面 ---- ホーム画面（#home）の上に、アプリ（#detail）と設定のシート（#sheet）を重ねる
let invite = null, busy = false, sheetOpen = false, detailOpen = false, stateHtml = '', mapFor = '', mapBox = null;
const joining = () => !S.secret || !!invite;
const inviteUrl = () => `${location.origin}/#join=${S.secret}&as=${other(S.role)}`;
// 中身が変わったときだけ書き直す（地図や動きをこわさないため）
function put(el, html) { if (el._h === html) return false; el._h = html; el.innerHTML = html; return true; }
const dummy = list => list.map(([i, t]) => `<div class="icon" aria-hidden="true"><i>${i}</i>${t}</div>`).join('');
const APPS = [['🌷', '写真'], ['📷', 'カメラ'], ['🧭', '地図'], ['⛅️', '天気'], ['⏰', '時計'], ['📝', 'メモ'], ['🎵', '音楽'], ['🎮', 'ゲーム']];
const setIcon = '<button class="icon" data-a="sheet"><i>⚙️</i>お試し設定</button>';

function render() {
  const start_ = joining(), mum = !start_ && S.role === 'parent', inviting = !start_ && synced && !S.peer && !S.skip && !DEMO;
  document.body.className = start_ ? 'start' : S.role;
  if (start_) put($('#home'), start());
  else if (mum) mumHome(); else childHome();
  if (mum) mumDetail();
  const sheet = !start_ && (sheetOpen || inviting);
  if (sheet && put($('#sheetBody'), inviting ? invitePanel() : S.role === 'child' ? childPanel() : mumPanel())) $('#sheet').scrollTop = 0;
  const q = $('#qr'); if (q && !q.firstChild) { const c = qrcode(0, 'M'); c.addData(inviteUrl()); c.make(); q.innerHTML = c.createSvgTag({ cellSize: 4, margin: 8, scalable: true }); }
  const show = (id, on) => { $(id).classList.toggle('open', on); $(id).inert = !on; };
  show('#detail', mum && detailOpen); show('#sheet', sheet); $('#shade').hidden = !sheet;
  $('#home').inert = sheet || (mum && detailOpen); if (sheet) $('#detail').inert = true;
  const done = !trip || trip.state !== 'going' || ended(trip) || !!trip.reply;
  document.querySelectorAll('.ackbtn').forEach(b => { b.disabled = done; if (trip?.reply) b.textContent = '返事しました'; });
}

function start() {
  const roles = invite ? [invite.as] : ['child', 'parent'];
  const label = { child: ['🏃', '子ども', '「今から帰る」を送る'], parent: ['🏠', 'ママ', '到着予定を受け取る（音が鳴ります）'] };
  return `<span class="logo">レイミー</span><h1>「今から帰る」が、<br>1回押すだけで届く。</h1>
    ${invite ? `<div class="card"><b>${NAMES[other(invite.as)]}の画面から招待されています</b><p class="muted">下を押すと、つながります。${S.secret ? '今のつながりは、この端末から外れます。' : ''}</p></div>` : '<p>この端末を使うのはどちらですか？</p>'}
    ${roles.map(r => `<button class="role" data-start="${r}"><i>${label[r][0]}</i><span><b>${label[r][1]}${invite ? 'として始める' : ''}</b><small>${label[r][2]}</small></span></button>`).join('')}
    ${invite && S.secret ? '<button class="link" data-a="decline">招待を使わない</button>' : ''}
    <details><summary>名前を変える</summary>${roles.map(r => `<label class="f">${label[r][1]}の名前<input type="text" id="n-${r}" maxlength="12" autocomplete="off" value="${NAMES[r]}"></label>`).join('')}</details>
    ${invite ? '' : '<p class="small">もう1人が先に始めているときは、その画面のQRコードを読み取ってください。</p>'}
    <p class="small">送るのは押した瞬間の場所だけ。家族の端末でしか読めない形にして送り、24時間で消します。</p>
    ${invite ? '' : '<a class="link" href="demo.html">1台で両方の画面を試す</a>'}`;
}

// 30分前の再通知を送れない理由（送れるときは空）
const noRemind = t => !t.remind ? `${REMIND_MIN}分以内に着くので、再通知はありません` : t.reminded || t.eta - now() <= REMIND_MIN * 60000 + 1000 ? '30分前の再通知は送りました' : '';
function childHome() {
  put($('#home'), `<section class="widget" id="widget" aria-label="レイミー ウィジェット"></section><div class="grid">${dummy(APPS)}</div><nav class="dock">${dummy([['📞', '電話'], ['✉️', 'メール']])}${setIcon}${dummy([['🌐', 'ブラウザ']])}</nav>`);
  const t = trip, going = t?.state === 'going' && t.eta && !ended(t), gps = S.place === 'gps', why = going ? noRemind(t) : '';
  put($('#widget'), !synced ? '<p class="muted">読み込んでいます…</p>' : going ? `<div class="ttl"><b>レイミー</b><span>${hm(t.sent)} ${esc(t.place)}から</span></div>
      <div class="eta">${hm(t.eta)}<small>ごろ着く</small></div>
      ${t.reply ? `<div class="reply">${esc(t.reply.name)}：${esc(t.reply.text)}</div>` : ''}
      <button class="demo" data-a="skip30" ${why ? 'disabled' : ''}>🔔 30分前の再通知を送る<small>（デモ用）</small></button>
      <div class="two"><button data-a="detour">やっぱ寄り道</button><button data-a="late">10分おくれる</button></div>
      <p class="muted">${why || (t.reply ? '返事が届きました' : '送りました。返事はまだありません')}</p>`
    : `<div class="ttl"><b>レイミー</b><span>家まで</span></div>
      <button class="go" data-a="go" ${busy ? 'disabled' : ''}>${busy ? '送っています…' : '🏠 今から帰る'}</button>
      <button class="place" data-a="sheet">📍 ${gps ? '現在地（GPS）から' : `${S.place}から・約${dur(ROUTES[S.place].min)}（お試し用）`}<span>変える ›</span></button>
      <p class="muted" id="gostate">${stateHtml || (t?.state === 'going' ? t.eta ? '到着予定の時間になりました。次に帰るときに、また押してね。' : `場所なしで送りました。${t.reply ? `${esc(t.reply.name)}：${esc(t.reply.text)}` : ''}` : t?.state === 'detour' ? '寄り道を伝えました。帰るときに、また押してね。' : '押すと、今いる場所だけ送ります（ずっとは追いません）')}</p>`);
}

const soundPrompt = () => soundOn ? '' : '<button class="unlock" data-a="ring">🔕 タップして、通知の音をオンにする</button>';
function mumHome() {
  put($('#home'), `<div class="clock" id="clock"></div><div id="sound"></div><div id="notes"></div><div class="grid">${dummy(APPS)}</div>
    <nav class="dock">${dummy([['📞', '電話']])}<button class="icon app" data-a="open"><i>🏠</i>レイミー<em id="badge" hidden></em></button>${setIcon}${dummy([['✉️', 'メール']])}</nav>`);
  put($('#clock'), `<b>${hm(now())}</b><span>${new Date(now()).toLocaleDateString('ja-JP', { month: 'long', day: 'numeric', weekday: 'long' })}${shift > 30000 ? `・お試しで${dur(Math.round(shift / 60000))}進めています` : ''}</span>`);
  put($('#sound'), soundPrompt());
  $('#badge').hidden = !S.unread; $('#badge').textContent = S.unread; $('#badge').setAttribute('aria-label', `未読${S.unread}件`);
}

const ICON = { 徒歩: '🚶', バス: '🚌', 地下鉄: '🚇', 電車: '🚆' };
function mumDetail() {
  const t = trip, bar = '<header><button class="back" data-a="close">‹ ホーム</button><b>レイミー</b><span>家族</span></header>';
  let html;
  if (!t) html = `<div class="card center"><p class="emoji">🍚</p><h2>まだ連絡はありません</h2><p class="muted">「今から帰る」が押されると、ここに到着予定が届きます。画面を開いたままにしておくと、音が鳴ります。</p></div>`;
  else {
    const left = t.eta ? Math.max(0, Math.ceil((t.eta - now()) / 60000)) : 0, over = t.state === 'going' && ended(t), r = ROUTES[t.place];
    const top = over ? `<h2>到着予定の時間になりました</h2><div class="eta">${hm(t.eta)}<small>ごろ着く予定</small></div><p>もうすぐ玄関が開くころ。${esc(t.name)}の「今から帰る」のお知らせは、ここまでです。</p>`
      : t.state === 'detour' ? `<h2>${esc(t.name)}：ちょっと寄り道して帰る</h2><p>到着予定は取り消されました。帰るときに、また届きます。</p>`
      : `<h2>${esc(t.name)}：今から帰る</h2>${t.eta ? `<div class="eta">${hm(t.eta)}<small>ごろ着く</small></div><p>あと約${dur(left)}</p>` : '<p>場所が取れなかったので、到着予定はありません。</p>'}`;
    const reply = t.state !== 'going' ? '' : t.reply ? `<div class="reply">返事しました：${esc(t.reply.text)}</div>`
      : over ? '' : `<div class="three">${['👍 了解', '🚶 気をつけてね', '🍚 ごはんあるよ'].map(x => `<button data-ack="${x}">${x.replace(' ', '<br>')}</button>`).join('')}</div>`;
    const route = t.state === 'going' && t.from ? `<p class="muted">📍 ${hm(t.sent)} に押した場所：${esc(t.place)}${r ? '' : `（家まで直線で約${km(t.from, HOME).toFixed(1)}km・${esc(t.mode)}）`}</p><div class="map" data-c="map" id="map"></div>
      ${r ? `<ol class="steps">${r.steps.map(([how, text, min]) => `<li class="${how === '徒歩' ? 'walk' : ''}"><span>${ICON[how]} ${text}</span><b>${min}分</b></li>`).join('')}</ol>` : ''}
      <p class="muted">${r ? 'お試し用に決めておいた経路と時間です（検索した結果ではありません）。' : '時間は直線距離からの目安、線は経路ではなく直線です。'}${t.reminded ? '30分前のお知らせは最初の到着予定から出したもので、位置は取り直していません。' : ''}</p>` : '';
    html = `<section class="card">${top}${reply}${route}</section>
      <section class="card"><h2>これまでのやりとり</h2><ul class="log">${[...t.log].reverse().map(([a, x]) => `<li><time>${hm(a)}</time><span>${esc(x)}</span></li>`).join('')}</ul></section>`;
  }
  if (!put($('#detail'), `${bar}<div class="body">${soundPrompt()}${html}</div>`)) return;
  const slot = $('#map');   // 画面を書き直しても、地図は作り直さずに使い回す
  if (slot && mapFor === t.trip && mapBox) slot.replaceWith(mapBox);
  else if (slot) { mapFor = t.trip; mapBox = slot; drawMap(slot, line(t)); }
}

const qrBlock = () => `<div class="qr" id="qr"></div><button data-a="share">リンクを送る</button><p class="muted">このリンクを持つ人は中身を読めます。家族以外には渡さないでください。</p>`;
const invitePanel = () => `<h2>${NAMES[other(S.role)]}のスマホで読み取る</h2>${qrBlock()}<p class="muted">相手がつながると、自動でホーム画面になります。</p><button class="link" data-a="skipInvite">先にホーム画面を見る</button>`;
function morePanel() {
  const push = canPush() ? S.push ? '<p>オンになっています</p>' : '<button data-a="push">通知をオンにする</button>' : '<p class="muted">iPhoneは、共有ボタン →「ホーム画面に追加」で置いたアイコンから開くと、通知をオンにできます。</p>';
  return `<button data-a="reset">↺ 最初から</button>${DEMO ? '' : `<h3>${NAMES[other(S.role)]}のスマホをつなぐ</h3>${qrBlock()}
    <h3>画面を閉じていても受け取る</h3>${push}<p class="muted">閉じているときの通知は、レイミーの音ではなく、スマホの標準の音になります。</p>
    <h3>送るもの・送らないもの</h3><p class="muted">送るのは、名前、押した瞬間の場所、到着予定、返事。暗号化してから送るので、サーバーでは読めません。24時間で消えます。地図を出すと、地図の範囲が OpenStreetMap に伝わります。</p><button data-a="leave">この端末のつながりを外す</button>`}`;
}
const panelHead = '<div class="sh"><h2>お試し設定</h2><button class="back" data-a="closeSheet">閉じる</button></div>';
const mumPanel = () => `${panelHead}<button data-a="ring">🔔 音を試す</button>${morePanel()}`;
function childPanel() {
  const going = trip?.state === 'going' && trip.eta && !ended(trip);
  return `${panelHead}<label class="f">今いる場所<select data-s="place">${[...Object.keys(ROUTES), 'gps'].map(k => `<option value="${k}" ${k === S.place ? 'selected' : ''}>${k === 'gps' ? '現在地（GPS）' : k}</option>`).join('')}</select></label>
    <p class="muted">${S.place === 'gps' ? '押したときに1回だけ位置を取ります。時間は直線距離からの目安です。' : 'お試し用に決めておいた経路と時間で、検索した結果ではありません。端末の位置は使いません。'}家は京都市中京区のあたり（例）で固定です。${going ? '次に「今から帰る」を押すときから変わります。' : ''}</p>
    <h3>時間を進める</h3><button data-a="skipEta" ${going ? '' : 'disabled'}>⏩ 到着予定の時刻まで進める</button><p class="muted">${going ? '2台の時計が一緒に進みます' : '「今から帰る」を送ると使えます'}</p>${morePanel()}`;
}

// ---- 操作 ----
const canPush = () => !DEMO && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
async function subscribe() {
  const reg = await navigator.serviceWorker.ready;
  const { key } = await (await fetch('/api/key')).json();
  const raw = Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
  await Raimy.kvSet('secret', S.secret);
  const sub = await reg.pushManager.getSubscription() || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: raw });
  await api('sub', 'POST', { role: S.role, sub: sub.toJSON() });
}
async function begin(role) {
  if (role === 'parent') ring();   // タップの中で鳴らして、あとから自動で鳴らせるようにする
  const name = $(`#n-${role}`)?.value.trim() || NAMES[role];
  S = { ...EMPTY, secret: invite?.secret || Raimy.newSecret(), role, name, peer: invite ? NAMES[other(role)] : '' };
  invite = null; sheetOpen = detailOpen = synced = false; trip = null; shift = 0; cur = 0; gen = ''; stateHtml = '';
  save(); saveUrl(); render(); stayAwake();
  await connect(); await send({ t: 'join', role }, { id: `join-${role}-${uid()}` });
}

const locate = () => new Promise((ok, ng) => {
  if (!navigator.geolocation) return ng(new Error('この端末では場所が取れません'));
  navigator.geolocation.getCurrentPosition(p => ok([+p.coords.latitude.toFixed(4), +p.coords.longitude.toFixed(4)]),
    e => ng(new Error(e.code === 1 ? '場所の利用が許可されていません' : '場所が取れませんでした')), { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 });
});
async function go() {
  const r = ROUTES[S.place];
  if (r) return sendGo({ from: r.ll, place: S.place, mode: r.mode, min: r.min });
  busy = true; stateHtml = '場所を取っています…'; render();
  let from = null, why = '';
  try { from = await locate(); } catch (e) { why = e.message; }
  busy = false;
  if (from) return sendGo({ from, place: placeName(from), ...estimate(from) });
  stateHtml = `${esc(why)}。場所を選び直すか、<button data-a="goNoLoc">場所なしで送る</button>`; render();
}
async function sendGo(x) {
  const id = uid(), at = now(), eta = x ? at + x.min * 60000 : null, remind = !!x && x.min > REMIND_MIN;
  busy = true; stateHtml = ''; render();
  try { await send({ t: 'go', trip: id, at, eta, remind, ...x }, { to: 'parent', later: eta ? notices(id, eta, remind) : [] }); }
  catch { stateHtml = '<b>送れませんでした。</b>電波を確かめて、もう一度押してね。'; }
  busy = false; render();
}
// 時計を進める。予約してあるお知らせも、進めた時計に合わせて置き直す
async function skipTo(at) {
  const sh = Math.max(shift, at - Date.now()), remind = trip.remind && !trip.reminded && trip.eta - REMIND_MIN * 60000 >= at;
  await send({ t: 'shift', shift: sh }, { later: notices(trip.trip, trip.eta, remind, sh) });
  sheetOpen = false; render();
}

const local = {   // この端末の中だけで終わる操作
  ring, sheet() { sheetOpen = true; render(); }, closeSheet() { sheetOpen = false; render(); }, skipInvite() { S.skip = true; save(); render(); },
  open() { detailOpen = true; S.unread = 0; save(); clearNote(); $('#detail .body').scrollTop = 0; render(); }, close() { detailOpen = false; render(); },
  decline() { invite = null; saveUrl(); render(); connect(); },
};
const actions = {
  go, goNoLoc: () => sendGo(null),
  detour: () => send({ t: 'detour', trip: trip.trip }, { to: 'parent', id: `detour-${trip.trip}`, later: [] }),
  late() {
    const eta = trip.eta + 600000;
    return send({ t: 'late', trip: trip.trip, eta }, { to: 'parent', later: notices(trip.trip, eta, trip.remind && !trip.reminded) });
  },
  skip30: () => skipTo(trip.eta - REMIND_MIN * 60000), skipEta: () => skipTo(trip.eta),
  async reset() { await send({ t: 'reset' }, { later: [] }); sheetOpen = false; stateHtml = ''; render(); },
  async share() {
    const u = inviteUrl();
    if (navigator.share) { try { await navigator.share({ title: 'レイミー', text: 'レイミーでつながろう', url: u }); } catch { /* 閉じただけ */ } }
    else { await navigator.clipboard.writeText(u); toast('リンクをコピーしました'); }
  },
  async push() {
    if (await Notification.requestPermission() !== 'granted') return toast('通知が許可されていません');
    await subscribe(); S.push = true; save(); toast('通知をオンにしました'); render();
  },
  async leave() {
    if (this.dataset.sure !== '1') { this.dataset.sure = '1'; this.textContent = 'もう一度押すと外れます'; return; }
    try { const r = await navigator.serviceWorker?.getRegistration(); await (await r?.pushManager?.getSubscription())?.unsubscribe(); await Raimy.kvDel('secret'); } catch { /* 通知を使っていなければ何もしない */ }
    localStorage.removeItem('raimy2'); location.replace(location.pathname);
  },
};
let acting = false;   // 連打で二重に送らない
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-a],[data-ack],[data-start]'); if (!b || e.target.closest(':disabled')) return;
  if (local[b.dataset.a]) return local[b.dataset.a]();
  if (acting) return;
  acting = true;
  try {
    if (b.dataset.start) await begin(b.dataset.start);
    else if (b.dataset.ack) await send({ t: 'ack', trip: trip.trip, text: b.dataset.ack }, { to: 'child', id: `ack-${trip.trip}` });
    else await actions[b.dataset.a].call(b);
  } catch (err) { toast(err.name === 'TimeoutError' || err instanceof TypeError ? '送れませんでした。電波を確かめてね' : err.message); }
  acting = false;
});
$('#shade').onclick = () => { S.skip = true; local.closeSheet(); };
$('#banner').onclick = e => e.currentTarget.classList.remove('on');
document.addEventListener('change', e => { if (e.target.dataset.s) { S.place = e.target.value; stateHtml = ''; save(); e.target.blur(); render(); } });

function readHash() {
  const h = new URLSearchParams(location.hash.slice(1)), id = /^[a-f0-9]{32}$/, role = r => r === 'child' || r === 'parent';
  if (id.test(h.get('join') || '') && role(h.get('as'))) { if (h.get('join') !== S.secret) invite = { secret: h.get('join'), as: h.get('as') }; }
  else if (!S.secret && id.test(h.get('k') || '') && role(h.get('r'))) Object.assign(S, { secret: h.get('k'), role: h.get('r'), name: (h.get('n') || NAMES[h.get('r')]).slice(0, 12) });
}
if (!window.isSecureContext || !crypto.subtle) $('#home').innerHTML = '<div class="card"><h2>このままでは使えません</h2><p>https:// で始まるアドレスから開いてください。</p></div>';
else {
  readHash(); if (S.secret && !invite) { save(); saveUrl(); }
  addEventListener('hashchange', () => { readHash(); if (!invite) saveUrl(); render(); });
  render(); if (S.secret && !invite) { connect(); stayAwake(); }
  if (!DEMO && 'serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').then(() => { if (S.push && S.secret) subscribe().catch(() => {}); }).catch(() => {});
  setInterval(() => { if (!joining() && document.activeElement?.tagName !== 'SELECT') render(); }, 1000);   // 時計と「あと約〇分」
}
