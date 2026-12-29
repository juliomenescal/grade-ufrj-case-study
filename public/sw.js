/*
 * Service worker do Grade UFRJ — abre pelo cache; versões novas chegam em segundo plano.
 * • BUILD é preenchido no build (scripts/stamp-sw.mjs) com a versão e TODOS os arquivos dela. Cada deploy muda este
 *   arquivo, e o próprio navegador o verifica ao abrir o app: nenhuma verificação periódica, nenhum timer.
 * • Um cache por versão, preenchido por inteiro antes de valer. Se qualquer arquivo falhar, a instalação falha e a
 *   versão anterior continua intacta; o navegador tenta de novo na próxima abertura.
 * • A página aberta segue na versão em que abriu; a nova vale a partir da abertura seguinte.
 * • Nunca armazena respostas de API (Supabase) nem de outros domínios; dados e sessão ficam no localStorage (intocado aqui).
 */
const BUILD = { version: 'dev', assets: [] };
const PREFIX = 'grade-ufrj-cs-';
const CACHE = PREFIX + BUILD.version;
const INDEX = './index.html';
const STATIC = ['./manifest.webmanifest', './icons/icon-192.png', './brand/icone-interno-120.png'];

const scopeUrl = (u) => new URL(u, self.registration.scope).href;

async function install() {
  const c = await caches.open(CACHE);
  const res = await fetch(INDEX, { cache: 'no-cache' });
  if (!res.ok || res.redirected) throw new Error('index indisponível');
  // deploy trocado no meio da instalação (ou página de outra origem): HTML e arquivos precisam ser da mesma versão
  const refs = [...(await res.clone().text()).matchAll(/(?:src|href)="\.?\/?(assets\/[^"]+)"/g)].map((m) => m[1]);
  if (!refs.length || refs.some((a) => !BUILD.assets.includes(a))) throw new Error('index de outra versão');
  // no-cache = revalida: um 404 passageiro durante o deploy também sai como "immutable" e ficaria preso no cache HTTP
  await c.addAll([...BUILD.assets.map((a) => './' + a), ...STATIC].map((u) => new Request(u, { cache: 'no-cache' })));
  await c.put(INDEX, res);
}

self.addEventListener('install', (e) => {
  e.waitUntil(
    install().then(
      () => self.skipWaiting(),
      async (err) => {
        await caches.delete(CACHE); // nunca deixa uma versão pela metade
        throw err;
      },
    ),
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys() // ordem de criação: mantém a anterior mais recente (páginas ainda abertas nela) e remove as demais
      .then((ks) => Promise.all(ks.filter((k) => k.startsWith(PREFIX) && k !== CACHE).slice(0, -1).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

const fromCache = async (key) => {
  const own = await (await caches.open(CACHE)).match(key, { ignoreVary: true });
  return own ?? caches.match(key, { ignoreVary: true });
};

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return; // API/terceiros: sempre rede
  if (req.mode === 'navigate') {
    const page = url.origin + url.pathname;
    if (page !== scopeUrl('./') && page !== scopeUrl(INDEX)) return;
    // só o HTML DESTA versão (o de outra referenciaria outros arquivos)
    const hit = caches.open(CACHE).then((c) => c.match(INDEX, { ignoreVary: true }));
    e.respondWith(hit.then((r) => r ?? fetch(req)));
    // cache apagado pelo sistema (pouco espaço): refaz esta versão para o offline voltar a funcionar
    e.waitUntil(hit.then((r) => (r ? undefined : install().catch(() => undefined))));
    return;
  }
  e.respondWith(fromCache(req).then((hit) => hit ?? fetch(req)));
});
