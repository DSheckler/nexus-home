// Celular (movil.html + css/movil.css + js/movil.js [+ js/movil-luces.js diferido]):
// chequeos estáticos de estructura, navegación, fluidez y accesibilidad. Sin red ni DOM.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const PUB = path.join(__dirname, "..", "public");
const read = (p) => fs.readFileSync(path.join(PUB, p), "utf8");
const html = read("movil.html");
const css = read("css/movil.css");
const js = read("js/movil.js");
const luces = () => read("js/movil-luces.js");

test("celular: CSS y JS fuera del HTML (archivos versionables, sin inline)", () => {
  assert.ok(!/<style[\s>]/.test(html), "sin <style> inline");
  assert.ok(!/<script>(?![^<]*src)/.test(html.replace(/<script src="[^"]*"><\/script>/g, "")), "sin <script> inline");
  assert.match(html, /<link rel="stylesheet" href="css\/movil\.css">/);
  assert.match(html, /<script src="js\/movil\.js"><\/script>/);
  assert.ok(css.length > 5000 && js.length > 20000, "el contenido vive en los archivos");
});

test("celular: zoom permitido (sin user-scalable=no ni maximum-scale)", () => {
  assert.ok(!/user-scalable\s*=\s*no/.test(html));
  assert.ok(!/maximum-scale/.test(html));
  assert.match(html, /name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"/);
});

test("celular: Luces diferidas — no se cargan si se abre Compras/Notas", () => {
  for (const f of ["js/devstate.js", "js/roomsview.js", "js/usagechart.js", "js/movil-luces.js", "css/rooms.css"]) {
    assert.ok(!html.includes(`src="${f}"`) && !html.includes(`href="${f}"`), `${f} no va en el HTML inicial`);
    assert.ok(js.includes(`"${f}"`), `${f} se pide diferido desde movil.js`);
  }
  assert.match(js, /function assetUrl\(path\)/, "carga diferida con ?v=VERSION del HTML");
  assert.match(js, /n\.src = assetUrl\(path\)/);
  assert.match(js, /n\.href = assetUrl\(path\)/);
  assert.match(js, /if \(which === "lights"\) openLights\(\);/, "solo al abrir Luces");
  assert.equal((js.match(/openLights\(\);/g) || []).length, 3, "solo lo disparan abrir Luces, volver visible y reconectar estando en Luces");
  assert.match(luces(), /window\.NexusMovilLuces = \{ open, onLive/);
});

test("celular: aparatos solo en Luces (sin duplicación Casa vs Luces)", () => {
  const house = html.split('<section id="house"')[1].split("</section>")[0];
  const lights = html.split('<section id="lights"')[1].split("</section>")[0];
  assert.ok(!house.includes("hDevices"), "Casa ya no lista aparatos");
  assert.ok(lights.includes('id="hDevSec"') && lights.includes('id="hDevices"'), "aparatos dentro de Luces");
  assert.ok(!js.includes("/api/devices"), "movil.js ya no pide aparatos al abrir Casa");
  assert.match(luces(), /api\("\/api\/devices"\)/, "los aparatos se piden al abrir Luces");
});

test("celular: polling compra/notas solo con WS caído o cada 90 s, sin re-render si igual", () => {
  assert.ok(!/setInterval\(\(\) => \{ if \(document\.visibilityState === "visible"\) load\(\); \}, 15000\)/.test(js), "ya no pide cada 15 s siempre");
  assert.match(js, /const liveOk = !!\(live && live\.readyState === 1\);/);
  assert.match(js, /if \(!liveOk \|\| Date\.now\(\) - lastLoadAt >= 90000\) load\(\);/);
  for (const v of ["shopSig", "sugSig", "notesSig"]) assert.match(js, new RegExp(`sig === ${v}\\) return; ${v} = sig;`), v);
});

test("celular: refresco al reconectar el WebSocket y al volver visible", () => {
  assert.match(js, /if \(liveSeen\) \{ load\(\); if \(store\.get\("tab"\) === "lights"\) openLights\(\); \}/);
  assert.match(js, /document\.addEventListener\("visibilitychange", \(\) => \{ if \(document\.visibilityState === "visible"\) load\(\); \}\);/);
});

test("celular: navegación inferior de 4 destinos con todas las funciones mapeadas", () => {
  for (const [id, label] of [["navInicio", "Inicio"], ["navCasa", "Casa"], ["navFamilia", "Familia"], ["navMas", "Más"]]) {
    assert.match(html, new RegExp(`id="${id}"[^>]*>${label}</button>`), id);
  }
  assert.equal((html.match(/data-dest=/g) || []).length, 4, "exactamente 4 destinos");
  const map = { shop: "inicio", notes: "inicio", lights: "casa", tv: "casa", house: "casa",
    menu: "familia", chores: "familia", errands: "familia", abroad: "familia", power: "mas", admin: "mas" };
  for (const [view, dest] of Object.entries(map)) {
    assert.match(js, new RegExp(`${view}: \{ dest: "${dest}"`), `${view} → ${dest}`);
  }
  // Nada se borró: secciones e ids de siempre siguen existiendo
  for (const id of ["shop", "notes", "menu", "chores", "house", "tv", "lights", "power", "abroad", "admin",
    "shopList", "noteList", "menuList", "choreList", "hPresence", "hPlants", "hAbroad", "vacFrom", "inviteBtn",
    "vcfFile", "ltRooms", "scAdd", "pwNow", "warns", "frecuentes"]) {
    assert.ok(html.includes(`id="${id}"`), `id ${id} conservado`);
  }
  assert.match(js, /\$\("warns"\)\.classList\.toggle\("hidden", v\.dest !== "inicio"\)/, "avisos en Inicio");
  assert.match(html, /data-go="lights"/, "frecuentes en Inicio");
  assert.match(html, /<details class="h-sec admin-sec">\s*<summary>Vacaciones<\/summary>/, "admin plegable");
});

test("celular: invitado solo Compras y Notas", () => {
  assert.match(js, /\$\("app"\)\.classList\.add\("guest"\)/);
  assert.match(js, /if \(!\["shop", "notes"\]\.includes\(store\.get\("tab"\)\)\) tab\("shop"\);/);
  assert.match(css, /#app\.guest \.bottom-nav, #app\.guest \.freq, #app\.guest #subCasa, #app\.guest #subFamilia, #app\.guest #subMas \{ display: none !important; \}/);
});

test("celular: tokens, táctil 44, foco, reduced-motion y contraste", () => {
  for (const tok of ["--surface:", "--surface-elevated:", "--border:", "--accent:", "--success:", "--warning:", "--offline:", "--touch: 44px"]) {
    assert.ok(css.includes(tok), tok);
  }
  assert.match(css, /button, \.link, label\.link, \.file-btn, summary \{ min-height: var\(--touch\); \}/);
  assert.match(css, /:focus-visible \{ outline: 3px solid var\(--accent\); outline-offset: 2px; \}/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(css, /@media \(prefers-contrast: more\)/);
  assert.match(css, /@media \(prefers-color-scheme: dark\)/, "noche");
  assert.ok(!css.includes("backdrop-filter"), "sin blur pesado");
});
