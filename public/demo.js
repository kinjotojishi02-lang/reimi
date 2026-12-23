'use strict';
// 開くたびに新しい部屋を作り、本物と同じしくみで2つの画面をつなぐ
const secret = Raimy.newSecret();
for (const r of ['child', 'parent']) document.getElementById(r).src = `index.html?demo=${r}#k=${secret}&r=${r}`;
document.getElementById('reset').onclick = () => location.reload();
