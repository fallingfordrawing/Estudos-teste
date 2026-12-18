// sw.js — guarda o app para funcionar offline. Só guarda os ARQUIVOS DO APP; seus dados ficam no IndexedDB.
// Ao publicar uma versão nova, mude VERSION (o navegador percebe que este arquivo mudou).
const VERSION = "1.2.0-rc1";
// o nome do cache inclui o endereço (escopo) do app: duas cópias no mesmo usuario.github.io não apagam o cache uma da outra
const ESCOPO = self.registration.scope;
const CACHE = "tj-teste-" + VERSION + "@" + ESCOPO;
const FILES = ["./", "index.html", "styles.css", "app.js", "db.js", "srs.js", "data.js", "memoria.js", "plano.js", "sessao.js", "quiz.js", "inicio.js", "planoui.js", "estatisticas.js", "estatui.js", "manifest.webmanifest", "version.json",
  "icon-180.png", "icon-192.png", "icon-512.png", "icon-maskable-512.png"];

self.addEventListener("install", e => {
  // baixa tudo de novo (sem cache HTTP); se algum arquivo faltar, a versão nova NÃO é instalada e a atual continua
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: "reload" })))).catch(async err => { await caches.delete(CACHE); throw err; })); // instalação incompleta não deixa cache pela metade
  // não chama skipWaiting: a versão nova espera o usuário tocar em "Aplicar"
});
self.addEventListener("activate", e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith("tj-teste-") && (k.endsWith("@" + ESCOPO)) && k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});
self.addEventListener("message", e => {
  const d = e.data || {};
  if (d.tipo === "aplicar") self.skipWaiting();
  if (d.tipo === "info" && e.ports && e.ports[0]) caches.open(CACHE).then(c => c.keys()).then(ks => e.ports[0].postMessage({ versao: VERSION, arquivos: ks.length }));
});
self.addEventListener("fetch", e => {
  const r = e.request;
  if (r.method !== "GET") return;
  const url = new URL(r.url);
  if (url.origin !== location.origin) return; // o app não acessa nenhum serviço externo
  if (url.pathname.endsWith("/version.json")) { // notas da versão: tenta a rede primeiro
    e.respondWith(fetch(r, { cache: "no-store" }).catch(() => caches.match(r, { ignoreSearch: true })));
    return;
  }
  if (r.mode === "navigate") {
    e.respondWith(caches.open(CACHE).then(c => c.match("index.html")).then(m => m || fetch(r)));
    return;
  }
  e.respondWith(caches.open(CACHE).then(c => c.match(r, { ignoreSearch: true })).then(m => m || fetch(r)));
});
