// 教材アプリの Service Worker
// - アプリ本体（SHELL）: ネットがあれば最新を取り、なければ保存してある物を出す
// - 教材（content/ など）: アプリが「ダウンロード」した物を CONTENT キャッシュから出す
// - 外部（Google フォントなど）: 一度読んだ物を RUNTIME キャッシュに残す
const SHELL = 'shell-v1';
const CONTENT = 'content-v1';
const RUNTIME = 'runtime-v1';
const SHELL_FILES = [
  './', 'index.html', 'app/app.js', 'app/app.css', 'manifest.webmanifest', 'catalog.json',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png',
  'vendor/katex/0.16.9/katex.min.js', 'vendor/katex/0.16.9/katex.min.css',
  'vendor/katex/0.16.9/auto-render.min.js', 'vendor/jspdf/2.5.1/jspdf.umd.min.js',
];
const BASE = new URL('./', self.location).href;
const isShell = (url) => {
  const p = url.href.slice(BASE.length).split('?')[0];
  return p === '' || SHELL_FILES.includes(p);
};

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const c = await caches.open(SHELL);
    await Promise.all(SHELL_FILES.map(async (f) => {
      try { const r = await fetch(f, { cache: 'reload' }); if (r.ok) await c.put(f, r); } catch (_) {}
    }));
    self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const keep = [SHELL, CONTENT, RUNTIME];
    for (const k of await caches.keys()) if (!keep.includes(k)) await caches.delete(k);
    await self.clients.claim();
  })());
});

// ネット優先（待つのは最大 timeout ミリ秒）。だめなら保存してある物
async function networkFirst(req, cacheName, timeout) {
  const cache = await caches.open(cacheName);
  const key = req.url.split('?')[0];
  const net = fetch(req, { cache: 'no-store' }).then((r) => {
    if (r.ok) cache.put(key, r.clone());
    return r;
  });
  const saved = await cache.match(key) || (req.mode === 'navigate' ? await cache.match('./') : null);
  if (!saved) return net;
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(saved), timeout);
    net.then((r) => { clearTimeout(t); resolve(r.ok ? r : saved); }, () => { clearTimeout(t); resolve(saved); });
  });
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (url.href.startsWith(BASE)) {
    if (url.searchParams.has('dl')) return; // アプリがダウンロードする時は、そのままネットへ
    if (isShell(url)) { e.respondWith(networkFirst(req, SHELL, 3500)); return; }
    // 教材: 保存してあればそれ（?v= などは無視して探す）、なければネット
    e.respondWith((async () => {
      const hit = await caches.match(req, { ignoreSearch: true });
      if (hit) return hit;
      try {
        const r = await fetch(req);
        if (r.ok && r.type === 'basic') (await caches.open(RUNTIME)).put(req.url.split('?')[0], r.clone());
        return r;
      } catch (err) {
        if (req.mode === 'navigate') {
          return new Response('<meta charset="utf-8"><meta name="viewport" content="width=device-width"><p style="font:16px sans-serif;padding:24px">この教材はまだこの端末にダウンロードされていません。ネットにつないでから開いてください。</p>', { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
        }
        throw err;
      }
    })());
    return;
  }

  // 外部（フォント・CDN）: 保存してあればそれ、なければネットから取って保存
  e.respondWith((async () => {
    const cache = await caches.open(RUNTIME);
    const hit = await cache.match(req);
    if (hit) return hit;
    try {
      // できれば CORS で取る（不透明な応答は保存領域を大きく使うため）
      const r = await fetch(req.url, { mode: 'cors', credentials: 'omit' }).catch(() => fetch(req));
      if (r.ok || r.type === 'opaque') cache.put(req, r.clone());
      return r;
    } catch (err) {
      // フォントの CSS などがない時は空で返す（端末の字で表示される）
      if (req.destination === 'style') return new Response('', { headers: { 'Content-Type': 'text/css' } });
      if (req.destination === 'font') return new Response('', { status: 404 });
      throw err;
    }
  })());
});

self.addEventListener('message', (e) => {
  if (e.data === 'skipWaiting') self.skipWaiting();
});
