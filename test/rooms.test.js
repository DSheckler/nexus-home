// Habitaciones: agrupación, resumen, sectores, «todas» e ids (datos simulados)
const { test } = require("node:test");
const assert = require("node:assert/strict");
const DS = require("../public/js/devstate.js");

const HOUSE = () => [
  { id: "c1", kind: "light", name: "Cocina 1", room: "Cocina", on: true, connectivity: "online" },
  { id: "c2", kind: "light", name: "Cocina 2", room: "Cocina", on: false, connectivity: "online" },
  { id: "s1", kind: "light", name: "Salón 1", room: "Salón", on: true, connectivity: "checking" },
  { id: "s2", kind: "light", name: "Salón 2", room: "Salón", on: false },
  { id: "d1", kind: "light", name: "Dormitorio 1", room: "Dormitorio 1", on: false, connectivity: "offline", lastSeenAt: 1000 },
  { id: "x1", kind: "light", name: "Lámpara", room: "", on: false, off: false },
  { id: "p1", kind: "plug", name: "Termo", room: "Cocina", on: true, off: false },
  { id: "p2", kind: "plug", name: "Balcón", room: "Salón", on: false, off: true },
];

test("agrupación: una tarjeta por habitación (solo luces) y los enchufes al final", () => {
  const g = DS.groupRooms(HOUSE());
  assert.deepEqual(g.map((x) => x.name), ["Cocina", "Dormitorio 1", "Lámpara", "Salón", "Enchufes"]);
  assert.deepEqual(g[0].devices.map((d) => d.id), ["c1", "c2"]);
  assert.equal(g.at(-1).key, DS.PLUGS);
  assert.ok(g.at(-1).plug);
  assert.deepEqual(g.at(-1).devices.map((d) => d.id), ["p2", "p1"], "ordenados por nombre");
  assert.ok(!g.slice(0, -1).some((x) => x.devices.some((d) => d.kind === "plug")), "ningún enchufe en una habitación");
  assert.equal(g[0].color, DS.zoneColor("Cocina"));
});

test("agrupación: roomOf de la tablet manda sobre d.room; sin habitación usa el nombre; «Sin nombre» al final", () => {
  const devs = [{ id: "a", kind: "light", name: "", room: "" }, { id: "b", kind: "light", name: "Pasillo", room: "Cocina" }];
  const g = DS.groupRooms(devs, (d) => (d.id === "b" ? "Recibidor" : ""));
  assert.deepEqual(g.map((x) => x.name), ["Recibidor", "Sin nombre"]);
});

test("resumen en palabras", () => {
  const S = (devs, plug) => DS.roomSummary(devs, plug).text;
  assert.equal(S([{ on: true, off: false }, { on: true, off: false }]), "Todas encendidas");
  assert.equal(S([{ on: false, off: false }, { on: false, off: false }]), "Todas apagadas");
  assert.equal(S([{ kind: "plug", on: true, off: false }, { kind: "plug", on: true, off: false }], true), "Todos encendidos");
  assert.equal(S([{ on: true, off: false }, { on: false, off: false }, { on: true, connectivity: "offline" }, { connectivity: "checking" }]),
    "1 encendida · 1 apagada · 1 comprobando · 1 sin conexión");
  assert.equal(S([{ on: true, off: false }, { on: true, off: false }, {}]), "2 encendidas · 1 sin datos");
  assert.equal(S([{ on: true, off: true }]), "Sin conexión", "uno solo: su estado");
  const c = DS.roomSummary([{ on: true, off: false }, { off: true }]);
  assert.equal(c.on, 1); assert.equal(c.offline, 1); assert.equal(c.total, 2);
});

test("estado: online / checking / offline / unknown y datos antiguos solo con off", () => {
  assert.equal(DS.view({ on: true, off: false }).text, "Encendida");
  assert.equal(DS.view({ on: true, off: true }).text, "Sin conexión");
  assert.equal(DS.view({ on: true, connectivity: "checking" }).text, "Comprobando…");
  assert.equal(DS.view({}).text, "Sin datos");
  assert.equal(DS.view({ kind: "plug", on: false, off: false }).text, "Apagado");
});

test("última respuesta: solo si hay lastSeenAt y sin inventar precisión", () => {
  const now = 1_800_000_000_000;
  assert.equal(DS.seenText({ connectivity: "offline", lastSeenAt: now - 30_000 }, now), "sin conexión desde hace un momento");
  assert.equal(DS.seenText({ connectivity: "offline", lastSeenAt: now - 7 * 60_000 }, now), "sin conexión desde hace 7 min");
  assert.equal(DS.seenText({ connectivity: "checking", lastSeenAt: now - 3 * 3600_000 }, now), "última respuesta hace 3 h");
  assert.equal(DS.seenText({ off: true, lastSeenAt: now - 3 * 86400_000 }, now), "sin conexión desde hace 3 días");
  assert.equal(DS.seenText({ connectivity: "offline" }, now), "", "sin dato: no se inventa");
  assert.equal(DS.seenText({ connectivity: "online", lastSeenAt: now }, now), "", "en línea: no hace falta");
});

test("sectores: mismas claves en tablet y celular (roomKey sin tildes ni mayúsculas; enchufes aparte)", () => {
  assert.equal(DS.sectorOf({ kind: "light", room: "Salón" }), DS.roomKey("salon"));
  assert.equal(DS.sectorOf({ kind: "light", room: "" }, () => "Salón"), DS.roomKey("Salón"));
  assert.equal(DS.sectorOf({ kind: "plug", room: "Cocina" }), DS.PLUGS);
  assert.equal(DS.sectorOf({ kind: "light", name: "Lámpara" }), DS.roomKey("Lámpara"));
});

test("«todas» (tablet y celular): solo luces en línea de sectores desbloqueados, nunca enchufes", () => {
  const L = DS.SectorLocks({ ttl: 30000, setTimer: () => 0, clearTimer: () => {} });
  const keyOf = (d) => DS.sectorOf(d);
  const ids = () => DS.bulkTargets(HOUSE(), keyOf, L.isLocked).map((d) => d.id);
  assert.deepEqual(ids(), []);
  L.unlockAll([DS.roomKey("Cocina"), DS.roomKey("Salón"), DS.roomKey("Dormitorio 1"), DS.roomKey("Lámpara"), DS.PLUGS]);
  assert.deepEqual(ids(), ["c1", "c2", "x1"], "fuera: comprobando (s1), sin datos (s2), sin conexión (d1) y los enchufes");
  L.lock(DS.roomKey("Cocina"));
  assert.deepEqual(ids(), ["x1"]);
});

test("ids explícitos (tablet): con varios nunca hay enchufes; un solo enchufe por id sí", () => {
  const h = HOUSE();
  assert.deepEqual(DS.idsTargets(h, ["c1", "p1"]).map((d) => d.id), ["c1"]);
  assert.deepEqual(DS.idsTargets(h, ["p1", "p2"]).map((d) => d.id), [], "dos enchufes: ninguno");
  assert.deepEqual(DS.idsTargets(h, ["p1"]).map((d) => d.id), ["p1"]);
  assert.deepEqual(DS.idsTargets(h, ["nada"]), []);
  assert.deepEqual(DS.idsTargets(h, "c1"), [], "no es lista");
});

test("ids: limpieza (strings acotados, sin repetir, máximo 40)", () => {
  assert.deepEqual(DS.cleanIds(["a", "a", " b ", 3, null, "", "x".repeat(80)]), ["a", "b", "x".repeat(40)]);
  assert.equal(DS.cleanIds(Array.from({ length: 100 }, (_, i) => "id" + i)).length, DS.MAX_IDS);
  assert.equal(DS.cleanIds("a"), null);
});

test("mensaje de fallos parciales", () => {
  assert.equal(DS.partialMessage(4, 1), "3 de 4 respondieron; 1 no respondió.");
  assert.equal(DS.partialMessage(4, 3), "1 de 4 respondió; 3 no respondieron.");
  assert.equal(DS.partialMessage(4, 0), "");
  assert.equal(DS.partialMessage(3, 3), "Ninguno de los 3 respondió.");
  assert.equal(DS.partialMessage(0, 0), "");
  assert.equal(DS.partialMessage(2, 9), "Ninguno de los 2 respondió.", "nunca más fallos que aparatos");
});
