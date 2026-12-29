/*
 * Service worker do Grade UFRJ — app shell offline, armazenamento limitado.
 * • Nunca armazena respostas de API (Supabase) nem de outros domínios; dados acadêmicos ficam no localStorage.
 * • Instalação: pré-carrega index.html e os assets que ele referencia (offline já após a 1ª abertura).
 * • Navegação: rede primeiro (versões novas), cache como fallback; ao receber um index.html novo,
 *   remove assets de versões anteriores (cache não cresce a cada deploy).
 */
const CACHE = 'grade-ufrj-cs-shell-v2'; // v2: identidade visual atualizada
const STATIC = ['./', './index.html', './manifest.webmanifest', './icons/icon-192.png', './brand/icone-interno-120.png'];

const assetsOf = (html) => [...html.matchAll(/(?:src|href)="\.?\/?(assets\/[^"]+)"/g)].map((m) => new URL(m[1], self.registration.scope).href);

async function precache() {
  const c = await caches.open(CACHE);
  const res = await fetch('./index.html', { cache: 'no-cache' });
  if (!res.ok) throw new Error('index indisponível');
  const html = await res.clone().text();
  await c.addAll(STATIC.filter((u) => u !== './index.html' && u !== './'));
  await c.addAll(assetsOf(html));
  await c.put('./index.html', res.clone());
  await c.put('./', res);
}

async function prune(html) {
  const keep = new Set(assetsOf(html));
  const c = await caches.open(CACHE);
  for (const req of await c.keys()) if (req.url.includes('/assets/') && !keep.has(req.url)) await c.delete(req);
}

self.addEventListener('install', (e) => {
  e.waitUntil(precache().then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))) // caches de versões antigas do SW
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return; // API/terceiros: sempre rede
  if (req.mode === 'navigate') {
    e.respondWith(
      fetch(req)
        .then((r) => {
          if (r.ok) {
            const copy = r.clone();
            e.waitUntil(
              copy.text().then(async (html) => {
                const c = await caches.open(CACHE);
                const old = await (await c.match('./index.html'))?.text();
                if (old === html) return; // mesma versão: nada a fazer
                await c.put('./index.html', new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } }));
                await prune(html); // novo deploy: remove assets da versão anterior
              }),
            );
          }
          return r;
        })
        .catch(() => caches.match('./index.html')),
    );
    return;
  }
  // assets versionados por hash: cache primeiro (imutáveis)
  e.respondWith(
    caches.match(req).then(
      (hit) =>
        hit ||
        fetch(req).then((r) => {
          if (r.ok && url.pathname.includes('/assets/')) {
            const copy = r.clone();
            e.waitUntil(caches.open(CACHE).then((c) => c.put(req, copy)));
          }
          return r;
        }),
    ),
  );
});
