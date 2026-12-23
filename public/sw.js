importScripts('/core.js');
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('push', e => e.waitUntil((async () => {
  let title = 'レイミー', body = '家族から連絡が届きました', tag = 'raimy';
  try {
    const msg = e.data.json(), secret = await Raimy.kvGet('secret');
    const m = await Raimy.open(secret, msg.body), w = Raimy.words(m, msg.at);
    if (w) [title, body] = w;
    tag = m.trip || tag;
  } catch { /* 読めないときは、中身なしの通知だけ出す */ }
  await self.registration.showNotification(title, { body, tag, renotify: true, icon: '/icon-192.png', badge: '/icon-192.png' });
})()));
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (all[0]) return all[0].focus();
    return self.clients.openWindow('/');
  })());
});
