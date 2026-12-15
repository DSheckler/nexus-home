// lights.js con una tablet simulada: nada sale a la red ni toca aparatos reales
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function load(devices) {
  const store = new Map([["nexus.lights", JSON.stringify(devices)]]);
  const calls = [];
  const down = new Set();
  const win = {};
  const bridge = {
    lightCommand: () => true,
    lightScan: (id) => { setImmediate(() => win.NexusLights.done(id, true, "[]")); return true; },
    shellyRpc: (ip, method, params, id) => {
      calls.push({ ip, method, params: JSON.parse(params) });
      const dev = devices.find((d) => d.ip === ip);
      setImmediate(() => {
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
