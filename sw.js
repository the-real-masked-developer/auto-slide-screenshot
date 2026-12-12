/*
 * Service worker : rend l'app installable et utilisable hors connexion.
 * Stratégie « réseau d'abord » : en ligne, on sert toujours la dernière
 * version ; hors ligne, la copie en cache.
 */
'use strict';

var CACHE = 'auto-slide-screenshot-v1';
var ASSETS = [
  './',
  './index.html',
  './css/style.css',
  './js/detector.js',
  './js/zip.js',
  './js/pdf.js',
  './js/storage.js',
  './js/app.js',
  './manifest.webmanifest',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
  './icons/favicon-32.png'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE)
      .then(function (cache) { return cache.addAll(ASSETS); })
      .then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys()
      .then(function (keys) {
        return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
      })
      .then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  event.respondWith(
    fetch(req)
      .then(function (res) {
        if (res && res.ok && res.type === 'basic') {
          var copy = res.clone();
          caches.open(CACHE).then(function (cache) { cache.put(req, copy); });
        }
        return res;
      })
      .catch(function () {
        return caches.match(req, { ignoreSearch: true })
          .then(function (hit) {
            if (hit) return hit;
            if (req.mode === 'navigate') return caches.match('./index.html');
            return undefined;
          })
          .then(function (res) {
            return res || new Response('Hors ligne', { status: 503, statusText: 'Hors ligne' });
          });
      })
  );
});
