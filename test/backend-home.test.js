// Backend 1.42.0 bloque B: /api/home core/slow compatible.
// KV simulada vacía y externos simulados: core no debe tocar la red.
const { test } = require("node:test");
const assert = require("node:assert/strict");

function fakeKv() {
  const map = new Map();
  return {
    map,
    async get(key, type) { const v = map.get(key); if (v == null) return null; return type === "json" ? JSON.parse(v) : v; },
    async put(key, value) { map.set(key, value); },
    async delete(key) { map.delete(key); },
  };
}

function stubExternals(counter) {
  const prev = global.fetch;
  global.fetch = async (url) => {
    const u = String(url);
    counter.push(u);
    if (u.includes("elprisetjustnu")) {
      return { ok: true, json: async () => Array.from({ length: 24 }, (_, h) => ({ time_start: `2026-01-01T${String(h).padStart(2, "0")}:00:00+01:00`, SEK_per_kWh: 1 })) };
    }
    if (u.includes("warnings")) return { ok: true, json: async () => [] };
    if (u.includes("air-quality")) return { ok: true, json: async () => ({ current: { european_aqi: 20 }, hourly: { uv_index: [1] } }) };
    if (u.includes("swpc.noaa")) return { ok: true, json: async () => [{ time_tag: "2026-12-15 21:00:00", kp: 3 }] };
    if (u.includes("api.open-meteo.com")) return { ok: true, json: async () => ({ hourly: { time: [], cloud_cover: [], is_day: [] } }) };
    throw new Error("fetch inesperado " + u);
  };
  return () => { global.fetch = prev; };
}

test("home core: solo campos core, sin externos ni powerMonth", async () => {
  const home = await import("../src/home.js");
  home._test.reset();
  const calls = [];
  const restore = stubExternals(calls);
  try {
    const core = await home.homeSnapshot({ NEXUS_KV: fakeKv() }, "core");
    assert.equal(core.part, "core");
    for (const f of home.CORE_FIELDS) assert.ok(f in core, `core trae ${f}`);
    for (const f of home.SLOW_FIELDS) assert.ok(!(f in core), `core no trae ${f} (se fusiona en el cliente)`);
    assert.equal(calls.length, 0, "core no llama a ningún externo");
    assert.ok(core.now > 0);
  } finally { restore(); }
});

test("home slow: campos slow cacheados; la segunda vez no hay red", async () => {
  const home = await import("../src/home.js");
  home._test.reset();
  const calls = [];
  const restore = stubExternals(calls);
  const env = { NEXUS_KV: fakeKv() };
  try {
    const slow = await home.homeSnapshot(env, "slow");
    assert.equal(slow.part, "slow");
    for (const f of home.SLOW_FIELDS) assert.ok(f in slow, `slow trae ${f}`);
    for (const f of home.CORE_FIELDS) assert.ok(!(f in slow), `slow no trae ${f}`);
    assert.ok(slow.power && slow.power.now.sek === 1);
    assert.ok(slow.powerMonth && slow.powerMonth.current, "powerMonth viene de su caché KV");
    assert.ok(slow.slowAt > 0);
    const afterFirst = calls.length;
    assert.ok(afterFirst > 0);
    const again = await home.homeSnapshot(env, "slow");
    assert.equal(calls.length, afterFirst, "slow dentro del TTL: sin red");
    assert.equal(again.slowAt, slow.slowAt);
  } finally { restore(); home._test.reset(); }
});

test("home sin part (y part desconocido): completo y compatible con el panel actual", async () => {
  const home = await import("../src/home.js");
  home._test.reset();
  const calls = [];
  const restore = stubExternals(calls);
  const env = { NEXUS_KV: fakeKv() };
  // Los campos que el panel actual ya consume de /api/home
  const EXPECTED = ["timers", "shopping", "notes", "garbage", "power", "warnings", "settings", "dates",
    "reminders", "chores", "plants", "menu", "school", "abroad", "air", "aurora", "season", "ai",
    "presence", "errands", "shopSuggest", "receipts", "now", "powerMonth"];
  try {
    for (const part of [undefined, null, "", "loquesea"]) {
      const full = await home.homeSnapshot(env, part);
      assert.equal(full.part, "full");
      for (const f of EXPECTED) assert.ok(f in full, `completo trae ${f}`);
    }
  } finally { restore(); home._test.reset(); }
});

test("home slow: un externo que falla conserva el último valor bueno", async () => {
  const home = await import("../src/home.js");
  const extras = await import("../src/extras.js");
  home._test.reset(); extras._test.reset();
  const calls = [];
  const restore = stubExternals(calls);
  const env = { NEXUS_KV: fakeKv() };
  try {
    const first = await home.homeSnapshot(env, "slow");
    assert.ok(first.power);
    home._test.expireSlow();
    extras._test.expirePower();
    global.fetch = async (url) => {
      const u = String(url);
      if (u.includes("elprisetjustnu")) throw new Error("sin red");
      if (u.includes("warnings")) return { ok: true, json: async () => [] };
      if (u.includes("air-quality")) return { ok: true, json: async () => ({ current: { european_aqi: 20 }, hourly: { uv_index: [1] } }) };
      if (u.includes("swpc.noaa")) return { ok: true, json: async () => [{ time_tag: "2026-12-15 21:00:00", kp: 3 }] };
      if (u.includes("api.open-meteo.com")) return { ok: true, json: async () => ({ hourly: { time: [], cloud_cover: [], is_day: [] } }) };
      throw new Error("fetch inesperado " + u);
    };
    const second = await home.homeSnapshot(env, "slow");
    assert.ok(second.power, "power no parpadea a null si el externo falla");
    assert.equal(second.power.now.sek, first.power.now.sek);
  } finally { restore(); home._test.reset(); extras._test.reset(); }
});
