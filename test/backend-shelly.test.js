// Backend 1.42.0 bloque B: Shelly con limitador compartido y estado
// cacheado/coalescido. Sin nube real: fetch simulado, claves de mentira.
const { test } = require("node:test");
const assert = require("node:assert/strict");

const ENV = () => ({
  SHELLY_AUTH_KEY: "clave-de-prueba",
  SHELLY_SERVER: "shelly.example.test",
  NEXUS_KV: {
    async get(key, type) {
      if (key !== "devices") return null;
      const v = JSON.stringify([{ key: "salon", name: "Salón", id: "aaaaaaaaaaaa", type: "switch", channel: 0, room: "Salón" }]);
      return type === "json" ? JSON.parse(v) : v;
    },
    async put() {},
  },
});

const BULBS = [
  { id: "shellyplus1-aaaaaaaaaaaa", kind: "light", name: "Cocina 1" },
  { id: "shellyplug-bbbbbbbbbbbb", kind: "plug", name: "Termo" },
];

function stubShelly(calls) {
  const prev = global.fetch;
  global.fetch = async (url, opts) => {
    const u = String(url);
    calls.push({ url: u, at: Date.now(), body: JSON.parse(opts.body) });
    let payload = {};
    if (u.includes("/v2/devices/api/get")) {
      payload = [
        { id: "aaaaaaaaaaaa", online: true, status: { "light:0": { output: true, brightness: 80, temperature: 4000, apower: 7 }, "switch:0": { output: true, apower: 7 } } },
        { id: "bbbbbbbbbbbb", online: false, status: { "switch:0": { output: false, apower: 0 } } },
      ];
    }
    return { ok: true, text: async () => JSON.stringify(payload) };
  };
  return () => { global.fetch = prev; };
}

test("cloudState: cacheado 20 s por aparato y coalescido; subconjunto no repregunta", async () => {
  const cloud = await import("../src/shellycloud.js");
  cloud._test.reset(); cloud._test.setLimiterMs(1);
  const calls = [];
  const restore = stubShelly(calls);
  try {
    const [a, b] = await Promise.all([cloud.cloudState(ENV(), BULBS), cloud.cloudState(ENV(), BULBS)]);
    assert.equal(calls.length, 1, "dos pedidos a la vez, una consulta a la nube");
    assert.equal(a[BULBS[0].id].on, true);
    assert.equal(a[BULBS[0].id].power, 7);
    assert.equal(a[BULBS[1].id].online, false);
    assert.deepEqual(a, b);
    await cloud.cloudState(ENV(), [BULBS[0]]);
    assert.equal(calls.length, 1, "subconjunto ya cacheado: sin consulta");
    cloud._test.expireStatus();
    await cloud.cloudState(ENV(), BULBS);
    assert.equal(calls.length, 2, "vencidos los 20 s se vuelve a preguntar");
  } finally { restore(); cloud._test.reset(); }
});

test("una orden que obedece invalida el estado de ese aparato", async () => {
  const cloud = await import("../src/shellycloud.js");
  cloud._test.reset(); cloud._test.setLimiterMs(1);
  const calls = [];
  const restore = stubShelly(calls);
  try {
    await cloud.cloudState(ENV(), BULBS);
    assert.equal(calls.length, 1);
    const r = await cloud.cloudSet(ENV(), [BULBS[0]], { on: false });
    assert.deepEqual(r.ok, [BULBS[0].id]);
    await cloud.cloudState(ENV(), [BULBS[0]]);
    assert.equal(calls.filter((c) => c.url.includes("/api/get")).length, 2, "tras la orden se confirma el estado de verdad");
    await cloud.cloudState(ENV(), [BULBS[1]]);
    assert.equal(calls.filter((c) => c.url.includes("/api/get")).length, 2, "el otro aparato sigue cacheado");
  } finally { restore(); cloud._test.reset(); }
});

test("getDevices comparte la caché de estado y el limitador con cloudState", async () => {
  const cloud = await import("../src/shellycloud.js");
  const devices = await import("../src/devices.js");
  cloud._test.reset(); cloud._test.setLimiterMs(40);
  const calls = [];
  const restore = stubShelly(calls);
  try {
    await cloud.cloudState(ENV(), BULBS);
    const afterState = calls.length;
    const list = await devices.getDevices(ENV());
    assert.equal(calls.length, afterState, "dispositivos ya cacheados por el plano: sin consulta nueva");
    assert.equal(list.devices[0].online, true);
    assert.equal(list.devices[0].on, true);
    // Limitador compartido: una orden y un estado vencido a la vez no salen juntos
    cloud._test.expireStatus();
    calls.length = 0;
    await Promise.all([
      devices.controlDevice(ENV(), "salon", { on: false }),
      cloud.cloudState(ENV(), [BULBS[1]]),
    ]);
    assert.equal(calls.length, 2);
    assert.ok(Math.abs(calls[1].at - calls[0].at) >= 35, "arranques separados por el limitador único");
  } finally { restore(); cloud._test.reset(); }
});
