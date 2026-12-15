// Servidor: lo que guarda del estado de luces y enchufes (funciones puras, sin KV ni nube real)
const { test } = require("node:test");
const assert = require("node:assert/strict");
const load = () => import("../src/lightstate.js");
const NOW = 1_800_000_000_000;

test("POST estado: connectivity solo con valores válidos; off se mantiene para el celular", async () => {
  const { cleanBulb } = await load();
  assert.equal(cleanBulb({ id: "a", connectivity: "checking", off: false }, NOW).connectivity, "checking");
  assert.equal(cleanBulb({ id: "a", connectivity: "checking" }, NOW).off, false, "comprobando no es sin conexión");
  const off = cleanBulb({ id: "a", connectivity: "offline" }, NOW);
  assert.equal(off.connectivity, "offline"); assert.equal(off.off, true);
  assert.equal(cleanBulb({ id: "a", connectivity: "<script>" , off: true }, NOW).connectivity, "offline", "valor raro: se deduce de off");
  assert.equal(cleanBulb({ id: "a", connectivity: 7 }, NOW).connectivity, "online");
});

test("POST estado: tablet antigua (solo off) sigue funcionando", async () => {
  const { cleanBulb } = await load();
  const b = cleanBulb({ id: "a", name: "Cocina 1", on: true, off: true }, NOW);
  assert.equal(b.off, true); assert.equal(b.connectivity, "offline"); assert.equal(b.lastSeenAt, 0);
  assert.equal(cleanBulb({ id: "a", off: false }, NOW).connectivity, "online");
});

test("POST estado: lastSeenAt numérico y acotado", async () => {
  const { cleanBulb } = await load();
  const seen = (v) => cleanBulb({ id: "a", lastSeenAt: v }, NOW).lastSeenAt;
  assert.equal(seen(NOW - 1000.4), NOW - 1000);
  assert.equal(seen("x"), 0);
  assert.equal(seen(-5), 0);
  assert.equal(seen(Infinity), 0);
  assert.equal(seen(NOW + 60 * 60 * 1000), 0, "del futuro");
  assert.equal(seen(NOW - 2 * 365 * 24 * 3600 * 1000), 0, "demasiado viejo");
  assert.equal(Object.keys(cleanBulb({ id: "a", secreto: "x", ip: "10.0.0.1" }, NOW)).includes("ip"), false, "solo campos conocidos");
});

test("firma para el KV: lastSeenAt y consumo no cuentan como cambio", async () => {
  const { stateSig } = await load();
  const a = { bulbs: [{ id: "a", on: true, power: 3, lastSeenAt: 1 }] };
  const b = { bulbs: [{ id: "a", on: true, power: 9, lastSeenAt: 2 }] };
  assert.equal(stateSig(a), stateSig(b));
  assert.notEqual(stateSig(a), stateSig({ bulbs: [{ id: "a", on: false, power: 3, lastSeenAt: 1 }] }));
});

test("GET con la nube: actualiza connectivity, off y lastSeenAt", async () => {
  const { mergeCloud } = await load();
  const b = { id: "a", on: true, off: false, connectivity: "online", lastSeenAt: 5 };
  mergeCloud(b, { online: false }, NOW);
  assert.equal(b.connectivity, "offline"); assert.equal(b.off, true); assert.equal(b.lastSeenAt, 5);
  mergeCloud(b, { online: true, on: false, power: 0 }, NOW);
  assert.equal(b.connectivity, "online"); assert.equal(b.off, false); assert.equal(b.lastSeenAt, NOW); assert.equal(b.on, false);
  const same = { id: "z", connectivity: "checking" };
  mergeCloud(same, undefined, NOW);
  assert.equal(same.connectivity, "checking", "sin dato de la nube no cambia");
});

const BULBS = [
  { id: "c1", kind: "light", name: "Cocina 1", room: "Cocina", on: true },
  { id: "c2", kind: "light", name: "Cocina 2", room: "Cocina", on: false },
  { id: "p1", kind: "plug", name: "Termo", room: "Cocina", on: true },
  { id: "p2", kind: "plug", name: "Refrigerador", room: "Cocina", on: true },
];

test("servidor: orden con ids validada (lista, strings acotados, máximo 40, vacía = no válida)", async () => {
  const { lightCmd, MAX_IDS } = await load();
  const c = lightCmd({ ids: ["c1", "c1", 5, "x".repeat(99)], on: false });
  assert.deepEqual(c.ids, ["c1", "x".repeat(40)]);
  assert.equal(c.target, "#ids", "una tablet antigua no lo confunde con «todas»");
  assert.equal(lightCmd({ ids: [], on: true }), null);
  assert.equal(lightCmd({ ids: [7, null], on: true }), null);
  assert.equal(lightCmd({ ids: Array.from({ length: 300 }, (_, i) => "i" + i), on: true }).ids.length, MAX_IDS);
  assert.equal(lightCmd({ ids: ["c1"] }), null, "sin acción no es una orden");
  assert.deepEqual(lightCmd({ target: "Cocina", on: true }), { target: "Cocina", on: true }, "las órdenes de siempre no cambian");
});

test("servidor y nube de Shelly: con varios ids nunca enchufes; un solo enchufe por id sí", async () => {
  const { resolveTargets, lightCmd } = await load();
  const ids = (c) => resolveTargets(BULBS, c).map((b) => b.id);
  assert.deepEqual(ids(lightCmd({ ids: ["c1", "p1", "p2"], on: false })), ["c1"]);
  assert.deepEqual(ids(lightCmd({ ids: ["p1", "p2"], on: false })), [], "dos enchufes: ninguno");
  assert.deepEqual(ids(lightCmd({ ids: ["p2"], on: false })), ["p2"], "un enchufe por id");
  assert.deepEqual(ids({ target: "all", on: false }), ["c1", "c2"], "«todas» por nombre: solo luces (como antes)");
  assert.deepEqual(ids({ target: "Cocina", on: false }), ["c1", "c2"], "habitación: solo luces");
});
