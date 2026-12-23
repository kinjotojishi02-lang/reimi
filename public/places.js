'use strict';
// 場所と経路のデータ。所要時間はお試し用に決めておいた固定の値で、検索した結果ではない（分は待ち・乗り換え込みのだいたいの値）
const HOME = [35.0125, 135.7570];   // 家（京都市中京区のあたり・例）。烏丸御池駅の近くの適当な点で、特定の家ではない
const ST = {
  yumeshima: [34.6527, 135.3906], cosmo: [34.6471, 135.4124], benten: [34.6685, 135.4622], honmachi: [34.6823, 135.4988],
  umeda: [34.7032, 135.4977], osaka: [34.7025, 135.4959], shinosaka: [34.7325, 135.4986], ibaraki: [34.8155, 135.5623], takatsuki: [34.8512, 135.6172],
  yamazaki: [34.8939, 135.6792], katsuragawa: [34.9644, 135.7107], kyoto: [34.9858, 135.7588],
  shijo: [35.0022, 135.7597], oike: [35.0104, 135.7596], imadegawa: [35.0300, 135.7594], kitaoji: [35.0448, 135.7587], misono: [35.0572, 135.7511],
};
const JR = [ST.osaka, ST.shinosaka, ST.ibaraki, ST.takatsuki, ST.yamazaki, ST.katsuragawa, ST.kyoto, ST.shijo, ST.oike];   // 大阪→京都→烏丸御池
const fromKyoto = [['地下鉄', '烏丸線 京都→烏丸御池', 10], ['徒歩', '烏丸御池駅から家まで', 5]];
const ROUTES = {
  夢洲: { ll: [34.6527, 135.3878], mode: '電車', via: ['夢洲', '梅田', '京都', '家'], pts: [ST.yumeshima, ST.cosmo, ST.benten, ST.honmachi, ST.umeda, ...JR],
    steps: [['徒歩', '夢洲駅まで', 8], ['地下鉄', '中央線 夢洲→本町', 22], ['地下鉄', '御堂筋線 本町→梅田', 10], ['電車', 'JR京都線 大阪→京都', 40], ...fromKyoto] },
  京都産業大学: { ll: [35.0705, 135.7556], mode: 'バス・地下鉄', via: ['京都産業大学', '北大路', '家'], pts: [ST.misono, ST.kitaoji, ST.imadegawa, ST.oike],
    steps: [['徒歩', '京都産業大学前のバス停まで', 3], ['バス', '市バス北3 京都産業大学前→北大路', 20], ['地下鉄', '烏丸線 北大路→烏丸御池', 12], ['徒歩', '烏丸御池駅から家まで', 5]] },
  四条河原町: { ll: [35.0037, 135.7690], mode: '地下鉄', via: ['四条河原町', '四条', '烏丸御池', '家'], pts: [ST.shijo, ST.oike],
    steps: [['徒歩', '四条駅まで', 10], ['地下鉄', '烏丸線 四条→烏丸御池', 6], ['徒歩', '烏丸御池駅から家まで', 5]] },
  大阪駅: { ll: [34.7025, 135.4959], mode: '電車', via: ['大阪', '京都', '烏丸御池', '家'], pts: JR,
    steps: [['徒歩', '大阪駅のホームまで', 5], ['電車', 'JR京都線 大阪→京都', 35], ...fromKyoto] },
};
for (const r of Object.values(ROUTES)) r.min = r.steps.reduce((t, x) => t + x[2], 0);

// 現在地に名前をつけるときと、簡易地図の目印に使う一覧（外に送らず、端末の中だけで調べる。座標は国土地理院の地名検索から）
const PLACES = [['京都産業大学', 35.071, 135.7567], ['京都駅', 34.9853, 135.7585], ['四条駅', 35.0022, 135.7597], ['烏丸御池駅', 35.0104, 135.7596],
  ['今出川駅', 35.03, 135.7594], ['北大路駅', 35.0448, 135.7587], ['北山駅', 35.0512, 135.7657], ['国際会館駅', 35.0629, 135.7852], ['二軒茶屋駅', 35.078, 135.7659],
  ['出町柳駅', 35.0297, 135.77], ['三条京阪駅', 35.0093, 135.7743], ['京都河原町駅', 35.0037, 135.7686], ['桂駅', 34.9789, 135.7033], ['山科駅', 34.9912, 135.8154],
  ['二条駅', 35.011, 135.7418], ['嵐山駅', 35.0153, 135.6781], ['宇治駅', 34.8921, 135.8006], ['長岡京駅', 34.9233, 135.701], ['高槻駅', 34.8512, 135.6172],
  ['茨木駅', 34.815, 135.5622], ['新大阪駅', 34.7337, 135.5021], ['大阪駅', 34.7025, 135.4936], ['京橋駅', 34.6971, 135.5324], ['なんば駅', 34.6664, 135.4974],
  ['天王寺駅', 34.6473, 135.5152], ['夢洲駅', 34.6527, 135.3906], ['枚方市駅', 34.8161, 135.6486], ['大津駅', 35.0029, 135.8651], ['草津駅', 35.0223, 135.9613],
  ['奈良駅', 34.6808, 135.8191], ['三ノ宮駅', 34.6967, 135.1947]];
function km(a, b) {
  const r = x => x * Math.PI / 180, h = Math.sin(r(b[0] - a[0]) / 2) ** 2 + Math.cos(r(a[0])) * Math.cos(r(b[0])) * Math.sin(r(b[1] - a[1]) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}
function placeName(ll) {
  const [n, d] = PLACES.map(p => [p[0], km(ll, [p[1], p[2]])]).sort((a, b) => a[1] - b[1])[0];
  return d < 0.4 ? n : d < 2 ? `${n}の近く` : d < 15 ? `${n}から約${Math.round(d)}km` : '現在地';
}
// 現在地（GPS）のときの、直線距離からの見積もり
function estimate(from) {
  const road = km(from, HOME) * 1.3;
  const [mode, min] = road < 2 ? ['徒歩', road / 4.5 * 60] : road < 6 ? ['自転車・バス', road / 15 * 60 + 5] : ['電車', road / 50 * 60 + 15];
  return { mode, min: Math.max(1, Math.round(min)) };
}

// ---- 地図 ---- line は [押した場所, 途中の駅…, 家]
function drawMap(box, line, small) {   // small は通知の中の小さい地図（動かせない）
  if (!window.L) return drawSimpleMap(box, line);
  const from = line[0], home = line[line.length - 1];
  // 指でのスクロールをじゃましないよう、スマホでは1本指で動かせなくする（2本指の拡大はできる）
  const map = L.map(box, { zoomControl: !small, dragging: !small && !L.Browser.mobile, touchZoom: !small, doubleClickZoom: !small, keyboard: !small, scrollWheelZoom: false, zoomAnimation: false, fadeAnimation: false, zoomSnap: .25 });
  map.attributionControl.setPrefix(false);
  let loaded = false, dead = false;
  const fallback = () => { if (loaded || dead) return; dead = true; setTimeout(() => { map.remove(); drawSimpleMap(box, line); }, 0); };
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors' })
    .on('tileload', () => { loaded = true; }).on('load', fallback).addTo(map);
  setTimeout(fallback, 8000);
  L.polyline(line, { color: '#F97316', weight: 4, dashArray: '7 8' }).addTo(map);
  const pin = (ll, color, label, dir) => L.circleMarker(ll, { radius: 7, color: '#fff', weight: 2, fillColor: color, fillOpacity: 1 }).addTo(map)
    .bindTooltip(label, { permanent: true, direction: dir, className: 'maplabel', offset: [dir === 'left' ? -6 : 6, 0] });
  const east = home[1] >= from[1];
  pin(from, '#2563EB', '押した場所', east ? 'right' : 'left'); pin(home, '#16A34A', '家', east ? 'left' : 'right');
  map.fitBounds(line, { paddingTopLeft: small ? [14, 12] : [18, 16], paddingBottomRight: small ? [14, 24] : [18, 28], maxZoom: 16, animate: false });
}
// 地図の画像が読めないときの簡易地図
function drawSimpleMap(box, line) {
  const W = 320, H = 180, las = line.map(p => p[0]), los = line.map(p => p[1]), mid = a => (Math.min(...a) + Math.max(...a)) / 2, wide = a => Math.max(...a) - Math.min(...a);
  const cy = mid(las), cx = mid(los), k = Math.cos(cy * Math.PI / 180);
  const s = (W - 90) / Math.max(wide(los) * k, wide(las) * (W - 90) / (H - 70), 0.006);
  const P = ll => [W / 2 + (ll[1] - cx) * k * s, H / 2 + 6 - (ll[0] - cy) * s], f = n => n.toFixed(1);
  const a = P(line[0]), b = P(line[line.length - 1]), used = [a, b];
  let g = '';
  for (const [n, la, lo] of PLACES) {
    const q = P([la, lo]);
    if (q[0] < 8 || q[0] > W - 60 || q[1] < 14 || q[1] > H - 26 || used.some(u => Math.abs(u[0] - q[0]) < 68 && Math.abs(u[1] - q[1]) < 24)) continue;
    used.push(q); g += `<circle cx="${f(q[0])}" cy="${f(q[1])}" r="3" fill="#94A3B8"/><text x="${f(q[0] + 6)}" y="${f(q[1] + 4)}" font-size="10" fill="#64748B">${n}</text>`;
  }
  const pin = (q, c, t) => `<circle cx="${f(q[0])}" cy="${f(q[1])}" r="8" fill="${c}" stroke="#fff" stroke-width="3"/><text x="${f(Math.min(Math.max(q[0], 34), W - 34))}" y="${f(q[1] - 13)}" text-anchor="middle" font-size="12" font-weight="700" fill="${c}" stroke="#F1F5F9" stroke-width="3" paint-order="stroke">${t}</text>`;
  const pk = s / 111.32, bar = [.2, .5, 1, 2, 5, 10, 20, 50, 100].find(v => v * pk >= 36) || 100;
  box.className = box.dataset.c;
  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="押した場所から家までの簡易地図"><polyline points="${line.map(p => P(p).map(f).join()).join(' ')}" fill="none" stroke="#F97316" stroke-width="4" stroke-dasharray="7 6" stroke-linecap="round" stroke-linejoin="round"/>${g}${pin(a, '#2563EB', '押した場所')}${pin(b, '#16A34A', '家')}<path d="M12 ${H - 10}h${f(bar * pk)}" stroke="#64748B" stroke-width="2"/><text x="12" y="${H - 15}" font-size="10" fill="#64748B">${bar}km</text></svg>`;
}
