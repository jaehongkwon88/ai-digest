/* AI Pulse — lightweight service worker (PWA shell + offline fallback).
 *
 * Policy:
 *  - HTML navigations: NETWORK-FIRST so today's news, poll counts and comments are never stale.
 *    When offline, falls back to the last cached copy of the page. Uncached dated issues get
 *    an offline notice; other pages fall back to cached home, then the offline notice.
 *  - Static same-origin assets (CSS, icons, logos, manifest): stale-while-revalidate
 *    (serve cache instantly, refresh it in the background).
 *  - Scripts and every cross-origin request (Supabase REST for polls/comments, AdSense, GA4)
 *    are not intercepted at all, so they always go straight to the network.
 */
'use strict';

var VERSION = 'aipulse-sw-v20';
var STATIC_CACHE = VERSION + '-static';
var HTML_CACHE = VERSION + '-html';

var PRECACHE = [
  '/assets/site.css',
  '/assets/poll-float.js',
  '/assets/today-poll.json',
  '/assets/logo.svg',
  '/assets/logo-lockup.svg',
  '/assets/icon-192.png',
  '/assets/icon-512.png',
  '/assets/apple-touch-icon.png',
  '/favicon.svg',
  '/favicon.ico',
  '/manifest.webmanifest'
];

var OFFLINE_HTML = '<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width, initial-scale=1">' +
  '<title>오프라인 | AI Pulse</title>' +
  '<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;' +
  'background:#F6F7F9;color:#111214;font-family:system-ui,-apple-system,"Apple SD Gothic Neo",sans-serif;padding:24px;}' +
  '.box{max-width:340px;text-align:center;background:#fff;border:1px solid rgba(17,18,20,.1);border-radius:22px;padding:28px 22px;' +
  'box-shadow:0 10px 28px rgba(17,18,20,.06);}' +
  '.mark{display:inline-flex;align-items:center;justify-content:center;width:52px;height:52px;border-radius:14px;' +
  'background:linear-gradient(135deg,#4A76FF,#2140D8);color:#fff;font-weight:800;font-size:19px;margin-bottom:14px;}' +
  'h1{margin:0 0 8px;font-size:20px;line-height:1.35;}p{margin:0 0 16px;font-size:14px;line-height:1.6;color:#6B7078;}' +
  'a{display:inline-block;min-height:44px;line-height:44px;padding:0 20px;border-radius:999px;background:#2F5BFF;color:#fff;' +
  'font-weight:700;font-size:14px;text-decoration:none;}</style></head><body><div class="box">' +
  '<div class="mark">AI</div><h1>지금은 오프라인 상태예요</h1>' +
  '<p>인터넷에 연결되면 AI Pulse의 오늘의 AI 여론을 다시 불러올 수 있습니다.</p>' +
  '<a href="/">다시 시도하기</a></div></body></html>';

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(STATIC_CACHE).then(function (cache) {
      return Promise.all(PRECACHE.map(function (url) {
        return cache.add(new Request(url, { cache: 'reload' })).catch(function () {});
      }));
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (key) {
        return key.indexOf('aipulse-sw-') === 0 && key !== STATIC_CACHE && key !== HTML_CACHE;
      }).map(function (key) { return caches.delete(key); }));
    }).then(function () { return self.clients.claim(); })
  );
});

function isHtmlRequest(request, url) {
  if (request.mode === 'navigate') return true;
  if (request.destination === 'document') return true;
  var path = url.pathname;
  return path === '/' || path.slice(-1) === '/' || path.slice(-5) === '.html';
}

function isStaticAsset(request, url) {
  if (request.destination === 'script' || request.destination === 'worker') return false;
  var path = url.pathname;
  if (path.indexOf('/assets/') === 0) return true;
  return /\.(css|png|jpe?g|webp|gif|svg|ico|woff2?|webmanifest)$/i.test(path);
}

self.addEventListener('fetch', function (event) {
  var request = event.request;
  if (request.method !== 'GET') return;

  var url;
  try { url = new URL(request.url); } catch (e) { return; }
  // Cross-origin (Supabase polls/comments, AdSense, GA4): never intercepted.
  if (url.origin !== self.location.origin) return;

  // today-poll.json drives the site-wide floating poll bar and changes every morning at 06:00:
  // network-first so the latest poll always shows, with the last cached copy as an offline fallback.
  if (url.pathname === '/assets/today-poll.json') {
    event.respondWith(
      fetch(request).then(function (response) {
        if (response && response.ok && response.type === 'basic') {
          var pollCopy = response.clone();
          caches.open(STATIC_CACHE).then(function (cache) { cache.put(request, pollCopy); });
        }
        return response;
      }).catch(function () {
        return caches.match(request).then(function (hit) {
          return hit || new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
        });
      })
    );
    return;
  }

  if (isHtmlRequest(request, url)) {
    event.respondWith(
      fetch(request).then(function (response) {
        if (response && response.ok && response.type === 'basic') {
          var copy = response.clone();
          caches.open(HTML_CACHE).then(function (cache) { cache.put(request, copy); });
        }
        return response;
      }).catch(function () {
        return caches.match(request).then(function (hit) {
          if (hit) return hit;
          // Never display today's poll under an uncached historical issue URL.
          if (/^\/issues\/\d{4}-\d{2}-\d{2}\.html$/.test(url.pathname)) {
            var notice = OFFLINE_HTML
              .replace('인터넷에 연결되면 AI Pulse의 오늘의 AI 여론을 다시 불러올 수 있습니다.',
                '이 날짜의 이슈는 아직 저장되지 않았어요. 인터넷에 연결되면 다시 불러올 수 있습니다.')
              .replace('href="/"', 'href="' + url.pathname + '"');
            return new Response(notice, {
              status: 200,
              headers: { 'Content-Type': 'text/html; charset=utf-8' }
            });
          }
          return caches.match('/').then(function (rootHit) {
            if (rootHit) return rootHit;
            return new Response(OFFLINE_HTML, {
              status: 200,
              headers: { 'Content-Type': 'text/html; charset=utf-8' }
            });
          });
        });
      })
    );
    return;
  }

  if (isStaticAsset(request, url)) {
    event.respondWith(
      caches.open(STATIC_CACHE).then(function (cache) {
        return cache.match(request).then(function (cached) {
          var network = fetch(request).then(function (response) {
            if (response && response.ok && response.type === 'basic') {
              cache.put(request, response.clone());
            }
            return response;
          }).catch(function () { return cached; });
          return cached || network;
        });
      })
    );
  }
});
