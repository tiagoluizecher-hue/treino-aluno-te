"use strict";

/* Service worker do Treino do Aluno TE.
   - Cache somente do app shell estático (HTML/CSS/JS/manifest/ícones/logos).
   - HTML/JS/CSS/manifest: network-first com revalidação (no-cache),
     para nunca prender versão velha; o cache é só reserva offline.
   - index.html referencia app.js/styles.css/config.js com ?v=VERSION;
     ao republicar, subir VERSION aqui e no index.html juntos.
   - Ícones e logos: cache-first (arquivos estáveis).
   - NUNCA cacheia chamadas ao Supabase, APIs, GIFs de exercício nem
     qualquer dado do aluno: requisições de outra origem, não-GET e
     caminhos fora da lista do shell passam direto para a rede. */

const CACHE = "treino-te-shell-20270102-10";
const VERSION = "20270102-10";
const SHELL = [
  "./",
  "index.html",
  "styles.css?v=20270102-10",
  "app.js?v=20270102-10",
  "config.js?v=20270102-10",
  "manifest.webmanifest",
  "assets/icons/icon-192.png",
  "assets/icons/icon-512.png",
  "assets/icons/icon-maskable-192.png",
  "assets/icons/icon-maskable-512.png",
  "assets/icons/apple-touch-icon.png",
  "assets/logo-te-simbolo.png",
  "assets/logo-te-transparent.png",
  "assets/logo-te-fundo-preto.png"
];
const NETWORK_FIRST = /\.(?:html|js|css|webmanifest)$/;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  // Outra origem (Supabase, CDN, YouTube): nunca interceptar nem cachear.
  if (url.origin !== self.location.origin) return;

  const scopePath = new URL(self.registration.scope).pathname;
  const relative = url.pathname.startsWith(scopePath)
    ? url.pathname.slice(scopePath.length)
    : null;
  const isShell = relative !== null &&
    (relative === "" || SHELL.some((entry) => entry.split("?")[0] === relative));
  if (!isShell) return; // GIFs e qualquer outro caminho: rede direto.

  const cacheKey = relative === "" ? "./" : relative;

  if (request.mode === "navigate" || NETWORK_FIRST.test(relative)) {
    event.respondWith(
      fetch(request.url, { cache: "no-cache", credentials: "same-origin" })
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE).then((cache) => cache.put(cacheKey, copy));
          }
          return response;
        })
        .catch(() => caches.match(cacheKey, { ignoreSearch: true })
          .then((cached) => cached || caches.match("index.html")))
    );
    return;
  }

  // Ícones e logos: cache-first, preenchendo o cache na primeira vez.
  event.respondWith(
    caches.match(cacheKey).then((cached) => cached || fetch(request)
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(cacheKey, copy));
        }
        return response;
      }))
  );
});
