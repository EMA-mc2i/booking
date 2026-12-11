/* Service worker : l'application s'ouvre même sans réseau (écrans), mais les données viennent toujours du serveur.
   Réseau d'abord pour les fichiers de l'application (les mises à jour arrivent tout de suite), cache en secours.
   Les appels /api ne sont jamais mis en cache : aucune donnée de réservation ne reste dans le navigateur. */
const CACHE = 'booking-demo-v1';
const SHELL = ['./', 'manifest.webmanifest', 'logo-mc2i.png', 'icons/icon-192.png', 'demo-data.js', 'demo-api.js'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))));
  self.clients.claim();
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  /* /api et /auth (connexion, retour de Google, lien par mail) ne passent jamais par le cache */
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/') || url.pathname.startsWith('/auth/')) return;
  e.respondWith(
    fetch(e.request).then(r => {
      if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
      return r;
    }).catch(() => caches.match(e.request))
  );
});
