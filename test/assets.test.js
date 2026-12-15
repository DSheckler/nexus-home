// Archivos del panel con versión: el HTML pide todo con ?v=VERSION y la caché nunca mezcla
// JS/CSS de dos publicaciones. Assets falsos en memoria (sin red, sin secretos).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const load = () => import("../src/assets.js");
const V = "9.9.9";
const PUB = path.join(__dirname, "..", "public");
const LOCAL_CODE = /\b(?:src|href)=["']((?![a-z][a-z0-9+.-]*:|\/\/)[^"']*\.(?:js|css)(?:\?[^"']*)?)["']/gi;

// Imita a env.ASSETS: sirve public/ con las cabeceras de Cloudflare (ETag, must-revalidate)
function fakeAssets() {
  const seen = [];
  return {
    seen,
    async fetch(req) {
      seen.push({ url: req.url, inm: req.headers.get("If-None-Match") });
      const u = new URL(req.url);
      let p = u.pathname === "/" ? "/index.html" : u.pathname === "/movil" ? "/movil.html" : u.pathname;
      const file = path.join(PUB, p);
      if (!file.startsWith(PUB) || !fs.existsSync(file)) return new Response("no", { status: 404 });
      const type = p.endsWith(".html") ? "text/html; charset=utf-8" : p.endsWith(".css") ? "text/css" : p.endsWith(".js") ? "application/javascript" : "application/octet-stream";
      const etag = '"e' + fs.statSync(file).size + '"';
      const headers = { "Content-Type": type, "Cache-Control": "public, max-age=0, must-revalidate", ETag: etag, "Last-Modified": "Tue, 15 Dec 2026 10:00:00 GMT" };
      if (req.headers.get("If-None-Match") === etag) return new Response(null, { status: 304, headers });
      return new Response(fs.readFileSync(file), { status: 200, headers });
    },
  };
}
const get = (A, assets, p, h) => A.serveAsset(new Request("https://panel.test" + p, { headers: h || {} }), assets, V);

test("HTML de tablet y celular: cada JS/CSS local lleva exactamente ?v=VERSION y ninguno queda sin versión", async () => {
  const A = await load();
  for (const page of ["/", "/index.html", "/movil.html", "/movil"]) {
    const res = await get(A, fakeAssets(), page);
    assert.equal(res.status, 200, page);
    const html = await res.text();
    const refs = [...html.matchAll(LOCAL_CODE)].map((m) => m[1]);
    assert.ok(refs.length >= (page.startsWith("/movil") ? 2 : 18), `${page}: ${refs.length} referencias`); // 1.42: hojas pesadas y Luces móvil diferidas
    for (const r of refs) assert.match(r, new RegExp(`\\?v=${V.replace(/\./g, "\\.")}$`), `${page}: ${r}`);
    assert.match(html, new RegExp(`<meta name="nexus-assets" content="${V}">`), "versión para lo que se carga después");
    // Lo que no es código propio no se toca
    if (page === "/") assert.match(html, /href="manifest\.webmanifest"/), assert.match(html, /href="fonts\/figtree\.woff2"/);
  }
});

test("HTML: Cache-Control no-store, sin ETag ni Last-Modified, y nunca un 304 con HTML viejo", async () => {
  const A = await load();
  const assets = fakeAssets();
  const res = await get(A, assets, "/", { "If-None-Match": '"e1"', "If-Modified-Since": "Tue, 15 Dec 2026 10:00:00 GMT" });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Cache-Control"), "no-store");
  assert.equal(res.headers.get("ETag"), null);
  assert.equal(res.headers.get("Last-Modified"), null);
  assert.equal(assets.seen[0].inm, null, "la condición del navegador no llega a los assets");
});

test("JS/CSS con la versión vigente: caché larga e immutable", async () => {
  const A = await load();
  for (const p of ["/js/home.js", "/css/app.css", "/js/qrcode.js"]) {
    const res = await get(A, fakeAssets(), `${p}?v=${V}`);
    assert.equal(res.status, 200, p);
    assert.equal(res.headers.get("Cache-Control"), "public, max-age=31536000, immutable", p);
  }
});

test("JS/CSS con otra versión o sin versión: no-store (nunca immutable)", async () => {
  const A = await load();
  for (const q of ["?v=1.41.1", "", "?v=", "?x=1"]) {
    const res = await get(A, fakeAssets(), "/js/home.js" + q);
    assert.equal(res.headers.get("Cache-Control"), "no-store", q || "(sin versión)");
  }
  // 304 de un JS con versión antigua tampoco queda immutable
  const assets = fakeAssets();
  const etag = (await assets.fetch(new Request("https://panel.test/js/home.js"))).headers.get("ETag");
  const r304 = await get(A, assets, "/js/home.js?v=1.0.0", { "If-None-Match": etag });
  assert.equal(r304.status, 304);
  assert.equal(r304.headers.get("Cache-Control"), "no-store");
});

test("fuentes, iconos y manifest: se dejan con la revalidación de Cloudflare", async () => {
  const A = await load();
  for (const p of ["/fonts/figtree.woff2", "/manifest.webmanifest", "/icons/icon-192.png"]) {
    const res = await get(A, fakeAssets(), p);
    assert.equal(res.headers.get("Cache-Control"), "public, max-age=0, must-revalidate", p);
  }
});

test("reescritura: externas, API, anclas y versiones previas", async () => {
  const { versionHtml } = await load();
  const html = `<html><head><title>t</title></head><body>
    <script src="https://cdn.example/x.js"></script><script src="//cdn.example/y.js"></script>
    <a href="/api/x.js">a</a><a href="#top">b</a><link rel="stylesheet" href="./css/a.css?v=1.0.0&t=2">
    <script src='/js/b.js'></script></body></html>`;
  const out = versionHtml(html, V);
  assert.match(out, /src="https:\/\/cdn\.example\/x\.js"/);
  assert.match(out, /src="\/\/cdn\.example\/y\.js"/);
  assert.match(out, /href="\/api\/x\.js"/);
  assert.match(out, /href="\.\/css\/a\.css\?t=2&v=9\.9\.9"/);
  assert.match(out, /src='\/js\/b\.js\?v=9\.9\.9'/);
  assert.equal((out.match(/name="nexus-assets"/g) || []).length, 1);
  assert.equal((versionHtml(out, "10.0.0").match(/name="nexus-assets"/g) || []).length, 1, "no se duplica");
});

test("hojas diferidas (QR y pesadas) piden la misma versión que el HTML", () => {
  const core = fs.readFileSync(path.join(PUB, "js", "tabletcore.js"), "utf8");
  assert.match(core, /s\.src = assetUrl\(spec\.src\)/, "usa la versión del HTML");
  assert.match(core, /qrcode: \{ src: "js\/qrcode\.js"/, "el QR sigue diferido");
  // assetUrl toma la versión de <meta name="nexus-assets"> (la pone versionHtml)
  const fn = core.match(/function assetUrl\(path\) \{[\s\S]*?\n  \}/)[0];
  const doc = (v) => ({ querySelector: () => (v ? { content: v } : null) });
  const run = (v) => new Function("root", fn + "; return assetUrl('js/qrcode.js');")({ document: doc(v) });
  assert.equal(run(V), "js/qrcode.js?v=9.9.9");
  assert.equal(run(null), "js/qrcode.js", "sin servidor (archivo local) sigue funcionando");
  // Ningún otro JS/CSS se carga dinámicamente sin versión
  for (const f of fs.readdirSync(path.join(PUB, "js"))) {
    const t = fs.readFileSync(path.join(PUB, "js", f), "utf8");
    assert.ok(!/\.src\s*=\s*["'][^"']*\.js["']/.test(t), `${f}: script dinámico sin versión`);
    assert.ok(!/\.href\s*=\s*["'][^"']*\.css["']/.test(t), `${f}: hoja de estilo dinámica sin versión`);
  }
});

test("la versión de los assets es la del Worker (VERSION en src/index.js) y la config los hace pasar por él", () => {
  const idx = fs.readFileSync(path.join(__dirname, "..", "src", "index.js"), "utf8");
  assert.match(idx, /return serveAsset\(request, env\.ASSETS, VERSION\);/);
  const cfg = fs.readFileSync(path.join(__dirname, "..", "wrangler.jsonc"), "utf8");
  const m = cfg.match(/"run_worker_first":\s*(\[[^\]]*\])/);
  assert.ok(m, "run_worker_first configurado");
  const list = JSON.parse(m[1]);
  for (const p of ["/", "/index.html", "/movil.html", "/js/*", "/css/*"]) assert.ok(list.includes(p), p);
  assert.ok(!list.some((p) => p.startsWith("/api")), "la API sigue igual");
});
