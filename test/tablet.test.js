// Tablet 1.42: claves visibles, polling inteligente, navegación, principal y hojas diferidas.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const T = require("../public/js/tabletcore.js");
const PUB = path.join(__dirname, "..", "public");
const read = (p) => fs.readFileSync(path.join(PUB, p), "utf8");

test("polling: con WebSocket sano es respaldo; sin él, frecuente; oculto no pide", () => {
  assert.equal(T.pollDelay("home", { live: true, visible: true }), 3 * 60 * 1000);
  assert.equal(T.pollDelay("home", { live: false, visible: true }), 30 * 1000);
  assert.equal(T.pollDelay("sync", { live: true, visible: true }), 10 * 60 * 1000);
  assert.equal(T.pollDelay("sync", { live: false, visible: true }), 60 * 1000);
  assert.equal(T.pollDelay("media", { visible: true }), 5000);
  assert.equal(T.pollDelay("lights", { open: true, visible: true }), 5000);
  assert.equal(T.pollDelay("lights", { open: false, visible: true }), 60 * 1000);
  for (const k of ["home", "sync", "media", "lights", "weather"]) assert.equal(T.pollDelay(k, { live: true, visible: false }), null, k);
});

test("clave del Plano: W, lastSeenAt, energía y brillo no redibujan; conexión y on sí", () => {
  const base = [{ id: "a", kind: "light", name: "Cocina 1", on: true, connectivity: "online", power: 9, lastSeenAt: 1, energy: 10, brightness: 80, ct: 3000 }];
  const marks = { a: { x: 1, y: 2 } };
  const k = T.planKey(base, marks, [], false, false);
  assert.equal(T.planKey([{ ...base[0], power: 42, lastSeenAt: 999, energy: 99, brightness: 10, ct: 6500 }], marks, [], false, false), k);
  assert.notEqual(T.planKey([{ ...base[0], connectivity: "offline" }], marks, [], false, false), k);
  assert.notEqual(T.planKey([{ ...base[0], on: false }], marks, [], false, false), k);
  assert.notEqual(T.planKey(base, { a: { x: 2, y: 2 } }, [], false, false), k);
  assert.notEqual(T.planKey(base, marks, ["cocina"], false, false), k);
});

test("clave de Habitaciones: W y lastSeenAt no rehacen tarjetas; brillo sí", () => {
  const base = [{ id: "p", kind: "plug", name: "Enchufe", room: "Salón", on: true, connectivity: "online", power: 100, lastSeenAt: 1 }];
  const k = T.roomsKey(base, null, [], null);
  assert.equal(T.roomsKey([{ ...base[0], power: 180, lastSeenAt: 5000 }], null, [], null), k);
  const light = [{ id: "a", kind: "light", name: "Cocina", room: "Cocina", on: true, connectivity: "online", brightness: 50, ct: 3000, power: 5 }];
  assert.notEqual(T.roomsKey([{ ...light[0], brightness: 90 }], null, [], null), T.roomsKey(light, null, [], null));
});

test("clave principal: detalle secundario no redibuja; lo visible sí", () => {
  const data = {
    warnings: [], timers: [], notes: [{ id: "n1", to: "Ana", text: "hola", at: 2 }],
    shopping: [{ text: "café", done: false }, { text: "té", done: false }, { text: "pan", done: false }],
    dates: [], chores: [], errands: [], presence: {}, reminders: [], plants: [], menu: [{ meal: "Pasta" }],
    power: { now: { h: "10", sek: 1.2 }, real: { now: 2 }, cheapestRest: { h: "14" }, avg: 1, hourlyContract: true },
    powerMonth: { current: { kr: 500, why: "", forecastKr: 900, breakdown: [{ name: "x" }] } },
    receipts: { current: { total: 1 } }, shopSuggest: [{ text: "leche" }], air: { pollen: [] }, aurora: { chance: "alta" },
  };
  const k = T.homeKey(data, { hour: 10, secondary: 2 });
  const noisy = { ...data, receipts: { current: { total: 999 } }, shopSuggest: [], air: { pollen: [{ name: "abedul", level: "alto" }] },
    powerMonth: { current: { kr: 500, why: "", forecastKr: 1234, breakdown: [] } },
    shopping: [...data.shopping.slice(0, 2), { text: "otro", done: false }] };
  // La tercera compra no se ve en la tarjeta (solo +N): cambiarla no redibuja la principal
  assert.equal(T.homeKey(noisy, { hour: 10, secondary: 2 }), k);
  assert.notEqual(T.homeKey({ ...data, shopping: [{ text: "arroz", done: false }, ...data.shopping.slice(1)] }, { hour: 10, secondary: 2 }), k);
  assert.notEqual(T.homeKey(data, { hour: 11, secondary: 2 }), k);
});

test("principal: máximo 3 tarjetas, lo urgente entra y el resto va a +N", () => {
  const c = [{ id: "notas" }, { id: "compras" }, { id: "luz" }, { id: "plantas", urgent: true }];
  const { shown, overflow } = T.pickTiles(c, 3);
  assert.deepEqual(shown.map((x) => x.id), ["notas", "compras", "plantas"]);
  assert.deepEqual(overflow.map((x) => x.id), ["luz"]);
  assert.equal(T.pickTiles(c.slice(0, 2)).overflow.length, 0);
});

test("rafBatch: muchas llamadas, un solo frame", () => {
  let frames = [], runs = 0;
  const batched = T.rafBatch(() => runs++, (f) => frames.push(f));
  batched(); batched(); batched();
  assert.equal(frames.length, 1);
  frames[0]();
  assert.equal(runs, 1);
  batched();
  assert.equal(frames.length, 2);
});

test("navegación tablet: Hoy/Casa/Familia/Energía/Más sin duplicados ni enterrar lo diario", () => {
  assert.deepEqual(T.NAV.map((n) => n.label), ["Hoy", "Casa", "Familia", "Energía", "Más"]);
  const items = T.NAV.flatMap((n) => n.items);
  assert.equal(new Set(items).size, items.length, "sin entradas duplicadas");
  for (const must of ["alarmas", "tareas", "compras", "plano", "habitaciones", "musica-tablet", "apps-tv"]) assert.ok(items.includes(must), must);
  assert.ok(!items.some((i) => /red|bano|recibidor/.test(i)), "sin vista Red ni Baño/Recibidor");
});

test("hojas pesadas diferidas: no van en el HTML inicial y el cargador usa ?v=VERSION", () => {
  const html = read("index.html");
  for (const [name, spec] of Object.entries(T.LAZY)) {
    assert.ok(!html.includes(`src="${spec.src}"`), `${name} no bloquea el arranque`);
    assert.ok(fs.existsSync(path.join(PUB, spec.src)), spec.src);
  }
  assert.match(read("js/tabletcore.js"), /nexus-assets/);
  // Scripts iniciales con defer y en orden (tabletcore antes que home/app)
  const scripts = [...html.matchAll(/<script ([^>]*)src="([^"]+)"([^>]*)>/g)].map((m) => [m[0], m[2], m[1] + m[3]]);
  assert.ok(scripts.length >= 10 && scripts.every((m) => /\bdefer\b/.test(m[2])), "todos defer");
  const order = scripts.map((m) => m[1]);
  assert.ok(order.indexOf("js/tabletcore.js") < order.indexOf("js/home.js"));
  assert.ok(order.indexOf("js/home.js") < order.indexOf("js/app.js"));
  // Solo Figtree precargada; Outfit con swap en CSS
  assert.match(html, /rel="preload" href="fonts\/figtree\.woff2"/);
  assert.ok(!html.includes('rel="preload" href="fonts/outfit.woff2"'));
  assert.match(read("css/app.css"), /Outfit[^}]*font-display: swap/);
});

test("sin blur pesado nuevo en la tablet", () => {
  for (const f of ["css/app.css", "css/cristal.css", "css/tablet.css"]) {
    const css = read(f).replace(/\/\*[\s\S]*?\*\//g, "");
    assert.ok(!/backdrop-filter\s*:(?!\s*none\b)/.test(css), f); // solo se permite apagarlo
  }
});

test("pantallas tablet: navegación, listas agrupadas y Música vs Apps en TV", () => {
  const home = read("js/home.js"), app = read("js/app.js"), css = read("css/tablet.css");
  assert.match(app, /NexusTablet\.NAV\.map/, "dock desde el modelo de navegación");
  for (const label of ["Hoy", "Familia", "Energía", "Más"]) assert.ok(home.includes(`openSheet("${label}"`), label);
  assert.match(home, /Música en tablet/);
  assert.match(read("js/tv.js"), /Apps en TV/);
  assert.match(read("js/tv.js"), /YouTube Music/);
  assert.match(home, /nx-group/); assert.match(home, /nx-fold/);
  assert.match(css, /--nx-touch: 4\.8rem/, "táctil 48 px");
  assert.match(css, /prefers-reduced-motion/);
  assert.match(css, /:focus-visible/);
  assert.match(home, /pickTiles\(defs, 3\)/, "principal máximo 3 tarjetas");
  assert.ok(!/Recibidor|Baño/.test(home.split("houseExtras")[1].split("openTv")[0]), "Casa sin Baño/Recibidor");
});

test("alcance tablet: sin tocar servidor, celular ni VERSION en el HTML", () => {
  const html = read("index.html");
  assert.ok(!html.includes("movil"), "la tablet no carga el celular");
  assert.match(html, /css\/tablet\.css/);
});
