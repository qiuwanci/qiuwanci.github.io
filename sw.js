const CACHE_NAME = 'workstation-pwa-v27';

const ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './css/base.css',
  './css/components.css',
  './css/modules.css',
  './js/core/scenes.js',
  './js/core/store.js',
  './js/core/ui.js',
  './js/core/progresshub.js',
  './js/core/guide.js',
  './js/core/fileio.js',
  './js/core/llm.js',
  './js/core/skills.js',
  './js/core/plandata.js',
  './js/core/adaptive.js',
  './js/core/share.js',
  './js/modules/desktop.js',
  './js/modules/todo.js',
  './js/modules/planner.js',
  './js/modules/schedule.js',
  './js/modules/plan.js',
  './js/modules/focus.js',
  './js/modules/rag.js',
  './js/modules/quiz.js',
  './js/modules/askai.js',
  './js/modules/settings.js',
  './js/app.js'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(
        keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const req = event.request;

  // 跨域请求（CDN 解析组件、大模型接口）不进入缓存，直接走网络
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;

  // 同源资源：网络优先，拿到最新文件后回写缓存；离线时回退到缓存，保持可用。
  event.respondWith(
    fetch(req).then(res => {
      if (res && res.ok) {
        const copy = res.clone();
        caches.open(CACHE_NAME).then(c => c.put(req, copy));
      }
      return res;
    }).catch(() => caches.match(req) || caches.match('./index.html'))
  );
});
