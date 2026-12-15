// NEXUS Home - archivos del panel con versión: nunca mezclar JS/CSS de publicaciones distintas.
//
// Problema que resuelve: la tablet guardaba en caché cada archivo por su nombre (js/home.js) y,
// al recargar tras una publicación, podía quedarse con un JS viejo junto a un CSS nuevo.
//
// Estrategia (la versión sale de VERSION en src/index.js; no hay que editar nada a mano):
// - HTML (/, /index.html, /movil.html): se reescribe para que cada JS/CSS local lleve ?v=<VERSION>
//   y se agrega <meta name="nexus-assets"> (para lo que se carga después, como js/qrcode.js).
//   Va con Cache-Control: no-store y sin ETag/Last-Modified: cada recarga trae las referencias
//   de la versión vigente.
// - JS/CSS con ?v=<VERSION vigente>: caché de un año, immutable (la URL cambia en cada versión).
// - JS/CSS con otra versión o sin versión: no-store (no se guarda contenido nuevo bajo una URL vieja).
// - Fuentes, iconos y manifest: sin versión en la URL; se dejan como los sirve Cloudflare
//   (max-age=0, must-revalidate, con ETag): se revalidan en cada uso, así que un cambio llega solo.

export const IMMUTABLE = "public, max-age=31536000, immutable";
export const NO_STORE = "no-store";

const esc = (s) => String(s).replace(/[&"<>]/g, (c) => ({ "&": "&amp;", '"': "&quot;", "<": "&lt;", ">": "&gt;" })[c]);

// ¿Es una referencia local a un JS/CSS del panel? (no http:, //, data:, ni la API)
export function isLocalCode(ref) {
  const r = String(ref || "");
  if (/^[a-z][a-z0-9+.-]*:/i.test(r) || r.startsWith("//") || r.startsWith("#")) return false;
  const path = r.split(/[?#]/)[0];
  if (/^\/?api\//.test(path)) return false;
  return /\.(js|css)$/i.test(path);
}

// Agrega ?v=<version> (o reemplaza el que haya) a cada src/href local de JS/CSS
export function versionHtml(html, version) {
  const v = encodeURIComponent(version);
  let out = String(html).replace(/\b(src|href)=(["'])([^"']*)\2/gi, (m, attr, q, ref) => {
    if (!isLocalCode(ref)) return m;
    const hash = ref.includes("#") ? ref.slice(ref.indexOf("#")) : "";
    const [path, query = ""] = ref.replace(/#.*$/, "").split("?");
    const params = query.split("&").filter((p) => p && !/^v=/.test(p));
    params.push("v=" + v);
    return `${attr}=${q}${path}?${params.join("&")}${hash}${q}`;
  });
  const meta = `<meta name="nexus-assets" content="${esc(version)}">`;
  if (/<meta name="nexus-assets"[^>]*>/i.test(out)) out = out.replace(/<meta name="nexus-assets"[^>]*>/i, meta);
  else out = out.replace(/<head([^>]*)>/i, (m) => `${m}\n  ${meta}`);
  return out;
}

// Cache-Control para un JS/CSS según la versión pedida; null = no tocar (fuentes, iconos…)
export function codeCacheControl(url, version) {
  const u = typeof url === "string" ? new URL(url, "https://x") : url;
  if (!/^\/(js|css)\/.+\.(js|css)$/i.test(u.pathname)) return null;
  return u.searchParams.get("v") === String(version) ? IMMUTABLE : NO_STORE;
}

// ¿Puede esta ruta ser una página HTML? (raíz, .html o sin extensión, como /movil)
export const maybeHtml = (pathname) => pathname === "/" || /\.html$/i.test(pathname) || !/\.[a-z0-9]+$/i.test(pathname);

// Sirve un archivo del panel con las reglas de arriba. assets = env.ASSETS (o uno falso en tests).
export async function serveAsset(request, assets, version) {
  const url = new URL(request.url);
  let req = request;
  if (maybeHtml(url.pathname)) {
    // Sin «If-None-Match»: el HTML siempre se reescribe completo (nunca un 304 con HTML viejo)
    const headers = new Headers(request.headers);
    headers.delete("If-None-Match"); headers.delete("If-Modified-Since");
    req = new Request(request.url, { method: request.method, headers, redirect: "manual" });
  }
  const res = await assets.fetch(req);
  const type = res.headers.get("Content-Type") || "";
  if (res.status === 200 && /text\/html/i.test(type)) {
    const body = request.method === "HEAD" ? null : versionHtml(await res.text(), version);
    const headers = new Headers(res.headers);
    headers.delete("ETag"); headers.delete("Last-Modified"); headers.delete("Content-Length");
    headers.set("Cache-Control", NO_STORE);
    return new Response(body, { status: 200, headers });
  }
  const cc = codeCacheControl(url, version);
  if (!cc) return res;
  const out = new Response(res.body, res);
  out.headers.set("Cache-Control", cc);
  return out;
}
