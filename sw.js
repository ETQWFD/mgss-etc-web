/* 猛鬼宿舍 ETC 网页完整版 Service Worker：静态资源缓存 + 503/网络错误重试 */
const CACHE = 'mgss-etc-web-v37-20261226';
self.addEventListener('install', function(){ self.skipWaiting(); });
self.addEventListener('activate', function(e){
  e.waitUntil((async function(){
    try {
      const keys = await caches.keys();
      for (const k of keys) if (k.indexOf('mgss-etc-web-') === 0 && k !== CACHE) await caches.delete(k);
    } catch (e) {}
    await self.clients.claim();
  })());
});
function sleep(ms){ return new Promise(function(r){ setTimeout(r, ms); }); }
async function fetchRetry(req){
  let delay = 220;
  for (let i = 0; i < 5; i++) {
    try {
      const res = await fetch(req, { cache: 'no-store' });
      // 2xx/3xx 或非临时性错误直接返回；503/502/504/429/5xx/网络异常重试
      if (res && (res.status < 400 || (res.status !== 503 && res.status !== 502 && res.status !== 504 && res.status !== 429 && res.status < 500))) return res;
    } catch (e) {}
    await sleep(delay);
    delay = Math.min(delay * 2, 2600);
  }
  try { return await fetch(req); } catch (e) { return new Response('', { status: 504, statusText: 'Gateway Timeout' }); }
}
self.addEventListener('fetch', function(e){
  const req = e.request;
  if (req.method !== 'GET') return;
  let u;
  try { u = new URL(req.url); } catch (err) { return; }
  if (u.origin !== self.location.origin) return;
  // 根页面与 sw.js 始终走网络（带重试），保证更新能立即获取；其余静态资源缓存优先
  const isShell = u.pathname === '/mgss-etc-web/' || u.pathname.endsWith('/index.html') && !u.pathname.includes('/mgss-etc-web/play/') || u.pathname.endsWith('/sw.js');
  const hasRange = req.headers.has('range');
  e.respondWith((async function(){
    let cache = null;
    if (!isShell && !hasRange) {
      try {
        cache = await caches.open(CACHE);
        const hit = await cache.match(req, { ignoreVary: true });
        if (hit) return hit;
      } catch (err) {}
    }
    const res = await fetchRetry(req);
    if (cache && res && res.status === 200 && (res.type === 'basic' || res.type === 'default')) {
      try { await cache.put(req, res.clone()); } catch (err) {}
    }
    return res;
  })());
});
