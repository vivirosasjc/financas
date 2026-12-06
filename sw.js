// Guarda o app no aparelho para abrir sem internet.
// Ao publicar uma versão nova do index.html, aumente o número abaixo.
const CACHE = 'financas-v23';
const FILES = ['./', './index.html', './manifest.json',
  './icons/icon-192.png', './icons/icon-512.png', './icons/icon-maskable-512.png', './icons/apple-touch-icon.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('financas-v') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Só guarda os arquivos do próprio app, as bibliotecas do Firebase e a fonte Inter.
// A sincronização e o login falam direto com o Google, sem passar por aqui.
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  const mine = url.origin === self.location.origin;
  const lib = (url.hostname === 'www.gstatic.com' && url.pathname.startsWith('/firebasejs/'))
    || url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com';
  if (!mine && !lib) return;
  e.respondWith(
    fetch(e.request).then(r => {
      if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
      return r;
    }).catch(() => caches.match(e.request).then(r => r || (mine ? caches.match('./index.html') : Response.error())))
  );
});

// ---------- Notificações (lembretes de vencimento) ----------
// O robô do GitHub envia { data: { title, body, tag, url } } pelo Firebase Cloud Messaging.
self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (x) { d = { data: { body: e.data && e.data.text() } }; }
  const m = d.data || d.notification || d;
  const title = m.title || 'Minhas Finanças';
  e.waitUntil(self.registration.showNotification(title, {
    body: m.body || '',
    icon: 'icons/icon-192.png',
    badge: 'icons/icon-192.png',
    tag: m.tag || 'mf-lembrete',
    renotify: true,
    data: { url: m.url || './?ver=contas' }
  }));
});

// Tocar na notificação abre o app (ou traz para frente) na lista de contas.
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || './?ver=contas', self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    for (const c of list) { if (c.url.startsWith(self.registration.scope) && 'focus' in c) { c.navigate(url).catch(() => {}); return c.focus(); } }
    return self.clients.openWindow(url);
  }));
});
