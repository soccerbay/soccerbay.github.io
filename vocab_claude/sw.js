// 離線快取：程式碼「先上網、失敗用快取」，字典與函式庫「先用快取」
// 更新字典或函式庫後，把 VERSION 改一下，學生的瀏覽器就會重新下載。
const VERSION = 'erv-2026-12-15f';
const SHELL = ['./', 'index.html', 'css/style.css', 'config.js', 'manifest.webmanifest',
  'js/app.js', 'js/util.js', 'js/net.js', 'js/youtube.js', 'js/article.js', 'js/ocr.js', 'js/nlp.js',
  'js/dict.js', 'js/grammar.js', 'js/levels.js', 'data/levels.json', 'js/ai.js', 'js/docx-build.js', 'js/pdf-build.js', 'js/translate.js', 'js/crop.js', 'js/store.js',
  'vendor/compromise.min.js', 'vendor/readability.js', 'data/grammar.tsv', 'icons/icon-192.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  const immutable = /\/(data\/dict|vendor)\//.test(url.pathname) || url.pathname.endsWith('/data/wordex.json');
  if (immutable) {
    e.respondWith(caches.open(VERSION).then(async (c) => {
      const hit = await c.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) c.put(req, res.clone());
      return res;
    }));
  } else {
    e.respondWith(fetch(req).then((res) => {
      if (res.ok) caches.open(VERSION).then((c) => c.put(req, res.clone()));
      return res;
    }).catch(() => caches.match(req).then((r) => r || caches.match('index.html'))));
  }
});
