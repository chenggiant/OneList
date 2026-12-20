const cacheName = 'folio-BUILD_ID'
self.addEventListener('install', (e) =>
  e.waitUntil(caches.open(cacheName).then((c) => c.add('./Folio.html'))),
)
self.addEventListener('activate', (e) =>
  e.waitUntil(
    (async () => {
      for (const name of await caches.keys())
        if (name.startsWith('folio-') && name !== cacheName) await caches.delete(name)
      await self.clients.claim()
    })(),
  ),
)
self.addEventListener('fetch', (e) => {
  if (e.request.mode !== 'navigate' || !['/', '/Folio.html'].includes(new URL(e.request.url).pathname))
    return
  e.respondWith(fetch(e.request).catch(async () => (await caches.open(cacheName)).match('./Folio.html')))
})
