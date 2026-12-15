// Tests del estado de aparatos y de los candados por sector (datos simulados; nada real)
const { test } = require("node:test");
const assert = require("node:assert/strict");
const DS = require("../public/js/devstate.js");

// Reloj y temporizadores falsos para los candados
function fakeClock() {
  let t = 0, seq = 0;
  const timers = new Map();
  return {
    now: () => t,
    setTimer: (f, ms) => { const id = ++seq; timers.set(id, { at: t + ms, f }); return id; },
    clearTimer: (id) => timers.delete(id),
    advance(ms) {
      t += ms;
      for (const [id, x] of [...timers].sort((a, b) => a[1].at - b[1].at)) if (x.at <= t && timers.has(id)) { timers.delete(id); x.f(); }
    },
  };
}

test("mapeo: formato antiguo off/online", () => {
  assert.equal(DS.normalize({ on: true, off: false }).connectivity, "online");
  assert.equal(DS.normalize({ on: true, off: false }).power, "on");
  assert.equal(DS.normalize({ on: false, online: true }).power, "off");
  assert.equal(DS.normalize({ on: true, off: true }).connectivity, "offline");
  assert.equal(DS.normalize({ online: false }).connectivity, "offline");
  assert.equal(DS.normalize({}).connectivity, "unknown");
  assert.equal(DS.normalize({}).power, "unknown");
});

test("mapeo: sin conexión no afirma que esté apagado", () => {
  const s = DS.normalize({ on: false, off: true });
  assert.equal(s.power, "unknown");
  assert.equal(s.lastPower, "off");
  const v = DS.view({ name: "Cocina 1", on: true, off: true });
  assert.equal(v.text, "Sin conexión");
  assert.equal(v.canControl, false);
  assert.equal(v.isOn, false);
  assert.match(DS.offlineMessage("Cocina 1"), /^Cocina 1 no responde\. Revisa el interruptor de pared o el Wi-Fi/);
  assert.doesNotMatch(DS.offlineMessage("Cocina 1"), /apagad/);
});

test("mapeo: el campo nuevo connectivity manda sobre off", () => {
  assert.equal(DS.normalize({ connectivity: "checking", off: false }).connectivity, "checking");
  assert.equal(DS.view({ connectivity: "checking", on: true }).text, "Comprobando…");
  assert.equal(DS.view({ kind: "plug", on: true, off: false }).text, "Encendido");
});

test("transiciones: online → checking → offline → online", () => {
  const d = { id: "a", on: true };
  DS.markSeen(d, true, 1000);
  assert.equal(d.connectivity, "online"); assert.equal(d.lastSeenAt, 1000); assert.equal(d.off, false);
  DS.markSeen(d, false, 2000);
  assert.equal(d.connectivity, "checking", "una falla sola no es offline");
  assert.equal(d.off, false, "el celular no lo ve sin conexión por un timeout fugaz");
  DS.markSeen(d, false, 3000);
  assert.equal(d.connectivity, "offline"); assert.equal(d.off, true);
  assert.equal(d.lastSeenAt, 1000, "conserva la última vez que contestó");
  DS.markSeen(d, true, 4000);
  assert.equal(d.connectivity, "online"); assert.equal(d.off, false); assert.equal(d.fails, 0); assert.equal(d.lastSeenAt, 4000);
});

test("transiciones: una falla y luego respuesta vuelve a online sin pasar por offline", () => {
  const d = {};
  DS.markSeen(d, false, 1);
  assert.equal(d.connectivity, "checking");
  DS.markSeen(d, true, 2);
  assert.equal(d.connectivity, "online");
});

test("candados: todo parte bloqueado y se desbloquea solo el sector pedido", () => {
  const c = fakeClock();
  const L = DS.SectorLocks({ ttl: 30000, ...c });
  const cocina = DS.roomKey("Cocina"), salon = DS.roomKey("Salón");
  assert.equal(L.isLocked(cocina), true);
  L.unlock(cocina);
  assert.equal(L.isLocked(cocina), false);
  assert.equal(L.isLocked(salon), true);
  assert.equal(L.isLocked(DS.PLUGS), true);
});

test("candados: expiran a los 30 s y usar el sector renueva el plazo", () => {
  const c = fakeClock();
  let changes = 0;
  const L = DS.SectorLocks({ ttl: 30000, ...c });
  L.subscribe(() => changes++);
  const k = DS.roomKey("Dormitorio 1");
  L.unlock(k);
  c.advance(20000);
  assert.equal(L.touch(k), true);
  assert.equal(L.remaining(k), 30000);
  c.advance(20000);
  assert.equal(L.isLocked(k), false, "renovado: sigue abierto a los 40 s");
  c.advance(10001);
  assert.equal(L.isLocked(k), true, "30 s sin usarlo: se cierra solo");
  assert.ok(changes >= 2, "avisa al abrir y al cerrar");
  assert.equal(L.touch(k), false, "usar un sector cerrado no lo abre");
  assert.equal(L.isLocked(k), true);
});

test("candados: bloquear todo, abrir y cerrar", () => {
  const c = fakeClock();
  const L = DS.SectorLocks({ ttl: 30000, ...c });
  L.unlockAll([DS.roomKey("Cocina"), DS.PLUGS]);
  assert.deepEqual(L.openKeys().sort(), [DS.PLUGS, DS.roomKey("Cocina")].sort());
  L.toggle(DS.PLUGS);
  assert.equal(L.isLocked(DS.PLUGS), true);
  L.lockAll();
  assert.equal(L.openKeys().length, 0);
  c.advance(60000); // los temporizadores viejos no hacen nada
  assert.equal(L.openKeys().length, 0);
});

test("«todas» nunca toca enchufes ni sectores bloqueados ni aparatos sin conexión", () => {
  const c = fakeClock();
  const L = DS.SectorLocks({ ttl: 30000, ...c });
  const devs = [
    { id: "c1", kind: "light", room: "Cocina", off: false },
    { id: "c2", kind: "light", room: "Cocina", off: true },
    { id: "s1", kind: "light", room: "Salón", off: false },
    { id: "p1", kind: "plug", room: "Cocina", off: false },
  ];
  const keyOf = (d) => d.kind === "plug" ? DS.PLUGS : DS.roomKey(d.room);
  assert.deepEqual(DS.bulkTargets(devs, keyOf, L.isLocked).map((d) => d.id), [], "todo bloqueado: nada");
  L.unlock(DS.roomKey("Cocina"));
  L.unlock(DS.PLUGS);
  assert.deepEqual(DS.bulkTargets(devs, keyOf, L.isLocked).map((d) => d.id), ["c1"], "solo luces de la cocina que contestan");
  L.unlockAll([DS.roomKey("Cocina"), DS.roomKey("Salón"), DS.PLUGS]);
  const ids = DS.bulkTargets(devs, keyOf, L.isLocked).map((d) => d.id);
  assert.ok(!ids.includes("p1"), "un enchufe nunca se apaga en grupo");
  assert.deepEqual(ids, ["c1", "s1"]);
});

test("sectores: la clave no depende de mayúsculas ni tildes", () => {
  assert.equal(DS.roomKey("Salón"), DS.roomKey("salon"));
  assert.equal(DS.roomKey(""), "room:sin nombre");
});

test("«todas» solo incluye aparatos en línea: fuera los que se comprueban, sin datos o sin conexión", () => {
  const devs = [
    { id: "on", kind: "light", room: "Cocina", connectivity: "online" },
    { id: "chk", kind: "light", room: "Cocina", connectivity: "checking" },
    { id: "unk", kind: "light", room: "Cocina" },
    { id: "off", kind: "light", room: "Cocina", connectivity: "offline" },
    { id: "old", kind: "light", room: "Cocina", off: false },
  ];
  const ids = DS.bulkTargets(devs, (d) => DS.roomKey(d.room), () => false).map((d) => d.id);
  assert.deepEqual(ids, ["on", "old"], "formato antiguo con off:false cuenta como en línea");
});
