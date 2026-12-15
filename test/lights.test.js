// lights.js con una tablet simulada: nada sale a la red ni toca aparatos reales
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function load(devices, opt = {}) {
  const later = (f) => (opt.delay ? setTimeout(f, opt.delay) : setImmediate(f));
  const store = new Map([["nexus.lights", JSON.stringify(devices)]]);
  const calls = [];
  const down = new Set();
  const win = {};
  const bridge = {
    lightCommand: () => true,
    // La búsqueda en la red devuelve los aparatos que contestan (opt.scanFound), como objetos nuevos
    lightScan: (id) => { later(() => win.NexusLights.done(id, true, JSON.stringify(opt.scanFound ? devices.filter((d) => !down.has(d.ip)) : []))); return true; },
    shellyRpc: (ip, method, params, id) => {
      calls.push({ ip, method, params: JSON.parse(params) });
      const dev = devices.find((d) => d.ip === ip);
      later(() => {
        if (down.has(ip)) return win.NexusLights.done(id, false, "no responde");
        const st = { output: dev.on, brightness: 50, ct: 2700, apower: 1 };
        win.NexusLights.done(id, true, JSON.stringify(method.endsWith(".GetStatus") ? st : {}));
      });
      return true;
    },
  };
  Object.assign(win, { NexusAndroid: bridge, localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) } });
  const ctx = vm.createContext({ window: win, localStorage: win.localStorage, document: { hidden: false }, navigator: {}, console, clearTimeout, clearInterval, setImmediate,
    // Temporizadores que no mantienen vivo el proceso de los tests
    setTimeout: (f, ms) => { const t = setTimeout(f, ms); if (t.unref) t.unref(); return t; },
    setInterval: (f, ms) => { const t = setInterval(f, ms); if (t.unref) t.unref(); return t; } });
  ctx.self = ctx.window;
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../public/js/devstate.js"), "utf8"), ctx);
  win.NexusDevState = ctx.NexusDevState || win.NexusDevState;
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../public/js/lights.js"), "utf8"), ctx);
  win.NexusLights.init({ api: async () => ({}), toast: () => {}, h: () => ({}) });
  return { L: win.NexusLights, calls, down };
}

const DEVICES = () => [
  { id: "l1", kind: "light", comp: "cct", ip: "10.0.0.1", name: "Cocina 1", on: true },
  { id: "l2", kind: "light", comp: "cct", ip: "10.0.0.2", name: "Salón 1", on: true },
  { id: "p1", kind: "plug", comp: "switch", ip: "10.0.0.3", name: "Termo", on: true },
];

test("poll: un timeout pasa por «checking», luego offline, y vuelve a online solo", async () => {
  const { L, down } = load(DEVICES());
  const conn = () => L.list().find((b) => b.id === "l2").connectivity;
  await L.poll();
  assert.equal(conn(), "online");
  down.add("10.0.0.2");
  await L.poll();
  assert.equal(conn(), "checking");
  assert.equal(L.list().find((b) => b.id === "l2").off, false);
  await L.poll();
  assert.equal(conn(), "offline");
  assert.equal(L.list().find((b) => b.id === "l2").off, true);
  down.delete("10.0.0.2");
  await L.poll();
  assert.equal(conn(), "online");
});

test("reintentar: un aparato que sigue sin contestar queda sin conexión; al volver, online", async () => {
  const { L, down } = load(DEVICES());
  down.add("10.0.0.1");
  assert.equal(await L.retry("l1"), false);
  assert.equal(L.list().find((b) => b.id === "l1").connectivity, "offline");
  down.delete("10.0.0.1");
  assert.equal(await L.retry("l1"), true);
  assert.equal(L.list().find((b) => b.id === "l1").connectivity, "online");
});

test("«todas» (voz/celular) apaga solo luces, nunca el enchufe", async () => {
  const { L, calls } = load(DEVICES());
  await L.apply({ target: "all", on: false });
  const sets = calls.filter((c) => c.method.endsWith(".Set"));
  assert.deepEqual(sets.map((c) => c.ip).sort(), ["10.0.0.1", "10.0.0.2"]);
  assert.ok(!sets.some((c) => c.method.startsWith("Switch")), "el enchufe no se toca");
  assert.equal(L.list().find((b) => b.id === "p1").on, true);
});

test("ids explícitos: solo cambian esos aparatos", async () => {
  const { L, calls } = load(DEVICES());
  await L.apply({ ids: ["l1"], on: false });
  const sets = calls.filter((c) => c.method.endsWith(".Set"));
  assert.deepEqual(sets.map((c) => c.ip), ["10.0.0.1"]);
});

test("poll: dos consultas a la vez son una sola y no cuentan como dos fallas", async () => {
  const { L, calls, down } = load(DEVICES(), { delay: 40 });
  down.add("10.0.0.2");
  const a = L.poll(), b = L.poll();
  assert.equal(a, b, "la segunda espera la misma consulta");
  await Promise.all([a, b]);
  assert.equal(calls.filter((c) => c.method.endsWith(".GetStatus")).length, 3, "una consulta por aparato");
  assert.equal(L.list().find((x) => x.id === "l2").connectivity, "checking", "una sola falla: todavía no offline");
  await L.poll();
  assert.equal(L.list().find((x) => x.id === "l2").connectivity, "offline", "la siguiente consulta sí es la segunda falla");
});

test("tocar una luz: cambio al instante y, si la orden falla, vuelve a como estaba", async () => {
  const { L, down } = load(DEVICES(), { scanFound: true });
  down.add("10.0.0.1");
  const p = L.apply({ target: "l1", on: false });
  assert.equal(L.list().find((x) => x.id === "l1").on, false, "optimista");
  await assert.rejects(p);
  assert.equal(L.list().find((x) => x.id === "l1").on, true, "revertida aunque la búsqueda haya renovado la lista");
});

test("tocar una luz: si la orden funciona, queda el cambio", async () => {
  const { L } = load(DEVICES());
  await L.apply({ target: "l1", on: false });
  assert.equal(L.list().find((x) => x.id === "l1").on, false);
  assert.equal(L.list().find((x) => x.id === "l1").connectivity, "online");
});

test("tablet: orden con varios ids nunca toca enchufes; un enchufe solo por id sí", async () => {
  const { L, calls } = load(DEVICES());
  await L.apply({ ids: ["l1", "l2", "p1"], on: false });
  let sets = calls.filter((c) => c.method.endsWith(".Set"));
  assert.ok(!sets.some((c) => c.method.startsWith("Switch")), "el enchufe no se toca en grupo");
  assert.deepEqual(sets.map((c) => c.ip).sort(), ["10.0.0.1", "10.0.0.2"]);
  calls.length = 0;
  await L.apply({ ids: ["p1"], on: false });
  sets = calls.filter((c) => c.method.endsWith(".Set"));
  assert.deepEqual(sets.map((c) => c.method), ["Switch.Set"]);
});

test("tablet: una tablet nueva no confunde «#ids» de una orden vieja con «todas»", async () => {
  const { L } = load(DEVICES());
  await assert.rejects(L.apply({ target: "#ids", on: false }), /No encuentro/);
});

test("Habitaciones en la tablet: fallos parciales se dicen claro; si fallan todas, el error de siempre", async () => {
  const { L, down } = load(DEVICES());
  const A = L.roomsAdapter();
  down.add("10.0.0.2");
  const r = await A.send({ ids: ["l1", "l2"], on: false });
  assert.equal(r.msg, "1 de 2 respondió; 1 no respondió. Las que no respondieron quedaron como estaban.");
  assert.equal(r.settled, true);
  const ok = await A.send({ ids: ["l1"], on: true });
  assert.equal(ok.msg, "", "sin fallos no hay mensaje");
  down.add("10.0.0.1");
  await assert.rejects(A.send({ ids: ["l1", "l2"], on: true }), /No responden/);
});
