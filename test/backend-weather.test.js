// Backend 1.42.0 bloque B: clima compartido portada/detalle, stale, aire/aurora
// y precio/avisos con stale. Sin red real: fetch simulado.
const { test } = require("node:test");
const assert = require("node:assert/strict");

function forecastJson() {
  const days = Array.from({ length: 7 }, (_, i) => `2026-12-${15 + i}`);
  const hours = days.flatMap((d) => Array.from({ length: 24 }, (_, h) => `${d}T${String(h).padStart(2, "0")}:00`));
  return {
    current: { temperature_2m: 2.4, apparent_temperature: -1.2, weather_code: 3, is_day: 1, relative_humidity_2m: 80, wind_speed_10m: 4.6, wind_gusts_10m: 9.1, precipitation: 0, time: "2026-12-15T12:00" },
    hourly: {
      time: hours,
      temperature_2m: hours.map((_, i) => i % 24),
      precipitation_probability: hours.map(() => 10),
      precipitation: hours.map(() => 0),
      weather_code: hours.map(() => 3),
      wind_speed_10m: hours.map(() => 5),
      is_day: hours.map(() => 1),
    },
    daily: {
      time: days, weather_code: days.map(() => 3),
      temperature_2m_max: days.map(() => 4), temperature_2m_min: days.map(() => -2),
      sunrise: days.map((d) => d + "T08:30"), sunset: days.map((d) => d + "T15:30"),
      precipitation_sum: days.map(() => 0), precipitation_probability_max: days.map(() => 10),
      wind_speed_10m_max: days.map(() => 7),
    },
  };
}

function fakeKv(seed = {}) {
  const map = new Map(Object.entries(seed).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)]));
  const writes = [];
  return {
    map, writes,
    async get(key, type) { const v = map.get(key); if (v == null) return null; return type === "json" ? JSON.parse(v) : v; },
    async put(key, value) { writes.push(key); map.set(key, value); },
    async delete(key) { map.delete(key); },
  };
}

test("clima: portada y detalle comparten una descarga y conservan su formato", async () => {
  const w = await import("../src/weather.js");
  w._test.reset();
  let forecastCalls = 0, stationCalls = 0;
  const prevFetch = global.fetch;
  global.fetch = async (url) => {
    const u = String(url);
    if (u.includes("api.open-meteo.com")) { forecastCalls++; return { ok: true, json: async () => forecastJson() }; }
    if (u.includes("parameter/13.json")) { stationCalls++; return { ok: true, json: async () => ({ station: [] }) }; }
    throw new Error("fetch inesperado " + u);
  };
  try {
    const [home, detail] = await Promise.all([w.getWeather(), w.getWeatherDetail()]);
    assert.equal(forecastCalls, 1, "una sola descarga para las dos vistas");
    assert.equal(stationCalls, 1, "una sola consulta de estaciones");
    // Formato de siempre (compatibilidad con el panel actual)
    assert.equal(home.now.temp, 2); assert.equal(home.now.text, "Nublado");
    assert.equal(home.today.max, 4); assert.equal(home.today.temps.length, 24);
    assert.equal(home.days.length, 5);
    assert.equal(detail.now.humidity, 80); assert.equal(detail.days.length, 7);
    assert.equal(detail.days[0].hours.length, 24);
    assert.equal(home.stale, undefined);
    // Segunda vez dentro del TTL: sin red
    await w.getWeather(); await w.getWeatherDetail();
    assert.equal(forecastCalls, 1);
  } finally { global.fetch = prevFetch; }
});

test("clima: si Open-Meteo falla tras vencer, sirve stale marcado; sin caché, error", async () => {
  const w = await import("../src/weather.js");
  w._test.reset();
  const prevFetch = global.fetch;
  let fail = false;
  global.fetch = async (url) => {
    const u = String(url);
    if (u.includes("parameter/13.json")) return { ok: true, json: async () => ({ station: [] }) };
    if (fail) return { ok: false, status: 503, json: async () => ({}) };
    return { ok: true, json: async () => forecastJson() };
  };
  try {
    await assert.rejects((async () => { fail = true; return w.getWeather(); })(), /503/);
    fail = false;
    const fresh = await w.getWeather();
    assert.equal(fresh.stale, undefined);
    w._test.expire();
    fail = true;
    const stale = await w.getWeather();
    assert.equal(stale.stale, true);
    assert.equal(stale.now.temp, fresh.now.temp);
    const staleDetail = await w.getWeatherDetail();
    assert.equal(staleDetail.stale, true);
  } finally { global.fetch = prevFetch; w._test.reset(); }
});

test("aire/aurora: coalescing en el isolate y stale de KV si el externo falla", async () => {
  const { getAir } = await import("../src/outdoor.js");
  const kv = fakeKv();
  const env = { NEXUS_KV: kv };
  let calls = 0;
  const prevFetch = global.fetch;
  global.fetch = async () => {
    calls++;
    await new Promise((r) => setTimeout(r, 10));
    return { ok: true, json: async () => ({ current: { european_aqi: 25 }, hourly: { uv_index: [1], birch_pollen: [0], alder_pollen: [0], grass_pollen: [0], mugwort_pollen: [0], ragweed_pollen: [0] } }) };
  };
  try {
    const [a, b] = await Promise.all([getAir(env), getAir(env)]);
    assert.equal(calls, 1, "dos pedidos a la vez, una consulta fuera");
    assert.equal(a.aqi, 25); assert.deepEqual(a, b);
    assert.equal(kv.writes.filter((k) => k === "cache:air").length, 1, "una sola escritura KV");
    // Vencido en KV + externo caído = stale de KV, sin error
    const entry = JSON.parse(kv.map.get("cache:air"));
    entry.at -= 2 * 3600 * 1000;
    kv.map.set("cache:air", JSON.stringify(entry));
    global.fetch = async () => { throw new Error("sin red"); };
    const stale = await getAir(env);
    assert.equal(stale.aqi, 25);
  } finally { global.fetch = prevFetch; }
});

test("precio de la luz y avisos: coalescing y stale del mismo día / sin vencer", async () => {
  const extras = await import("../src/extras.js");
  extras._test.reset();
  const prevFetch = global.fetch;
  let priceCalls = 0, warnCalls = 0, fail = false;
  const priceJson = Array.from({ length: 24 }, (_, h) => ({ time_start: `2026-12-15T${String(h).padStart(2, "0")}:00:00+01:00`, SEK_per_kWh: 1 }));
  global.fetch = async (url) => {
    const u = String(url);
    if (fail) throw new Error("sin red");
    if (u.includes("elprisetjustnu")) { priceCalls++; return { ok: true, json: async () => priceJson }; }
    if (u.includes("warnings")) { warnCalls++; return { ok: true, json: async () => [] }; }
    throw new Error("fetch inesperado " + u);
  };
  try {
    const [p1, p2] = await Promise.all([extras.getPower(), extras.getPower()]);
    assert.equal(p1.now.sek, 1); assert.deepEqual(p1, p2);
    const priceCallsAfterFirst = priceCalls;
    await extras.getPower();
    assert.equal(priceCalls, priceCallsAfterFirst, "dentro del TTL no se vuelve a pedir");
    extras._test.expirePower();
    fail = true;
    const stale = await extras.getPower();
    assert.equal(stale.now.sek, 1, "con el externo caído se sirve el precio de hoy guardado");
    fail = false;
    const [w1, w2] = await Promise.all([extras.getWarnings({}), extras.getWarnings({})]);
    assert.deepEqual(w1, []); assert.deepEqual(w2, []);
    assert.equal(warnCalls, 1, "avisos: una sola consulta para pedidos simultáneos");
    extras._test.expireWarnings();
    fail = true;
    assert.deepEqual(await extras.getWarnings({}), [], "avisos stale sin error");
  } finally { global.fetch = prevFetch; extras._test.reset(); }
});
