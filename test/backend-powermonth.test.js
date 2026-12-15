// Backend 1.42.0 bloque B: powerMonth en caché KV con invalidación.
// Sin red real: precios simulados; KV simulada en memoria.
const { test } = require("node:test");
const assert = require("node:assert/strict");

function fakeKv() {
  const map = new Map();
  const puts = [];
  return {
    map, puts,
    async get(key, type) { const v = map.get(key); if (v == null) return null; return type === "json" ? JSON.parse(v) : v; },
    async put(key, value) { puts.push(key); map.set(key, value); },
    async delete(key) { map.delete(key); },
  };
}

function stubPrices(counter) {
  const prev = global.fetch;
  global.fetch = async (url) => {
    if (!String(url).includes("elprisetjustnu")) throw new Error("fetch inesperado " + url);
    counter.n++;
    const entries = Array.from({ length: 24 }, (_, h) => ({
      time_start: `2026-01-01T${String(h).padStart(2, "0")}:00:00+01:00`, SEK_per_kWh: 1,
    }));
    return { ok: true, json: async () => entries };
  };
  return () => { global.fetch = prev; };
}

const monthKey = () => new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", timeZone: "Europe/Stockholm" }).format(new Date());
const prevMonthKey = () => {
  const [y, m] = monthKey().split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
};

test("powerMonth: calcula una vez, guarda en KV y sirve fresco sin red", async () => {
  const c = await import("../src/consumption.js");
  const kv = fakeKv();
  const env = { NEXUS_KV: kv };
  const counter = { n: 0 };
  const restore = stubPrices(counter);
  try {
    const first = await c.powerMonth(env);
    assert.ok(first.current.kr >= 0);
    assert.ok(counter.n > 0, "el primer cálculo pide precios");
    const entry = JSON.parse(kv.map.get(`cache:powerMonth:${monthKey()}`));
    assert.equal(entry.data.current.kr, first.current.kr, "quedó guardado en KV");
    const afterFirst = counter.n;
    const second = await c.powerMonth(env);
    assert.deepEqual(second, first);
    assert.equal(counter.n, afterFirst, "fresco en KV: sin pedidos de precios");
    const cached = await c.powerMonthCached(env);
    assert.deepEqual(cached, first);
    assert.equal(counter.n, afterFirst, "la vía frecuente tampoco recalcula");
  } finally { restore(); }
});

test("powerMonth: equipos y lectura invalidan; dirty solo recalcula en consulta directa", async () => {
  const c = await import("../src/consumption.js");
  const { markPowerMonthStale } = await import("../src/cache.js");
  const kv = fakeKv();
  const env = { NEXUS_KV: kv };
  const counter = { n: 0 };
  const restore = stubPrices(counter);
  try {
    await c.powerMonth(env);
    // Cambiar equipos invalida: el siguiente cálculo trae el reparto por equipo
    await c.saveAppliances(env, [{ name: "Router", w: 10, h: 24 }]);
    assert.equal(kv.map.has(`cache:powerMonth:${monthKey()}`), false, "equipos: caché borrada");
    const withAppliances = await c.powerMonth(env);
    assert.ok(withAppliances.current.breakdown.some((r) => r.name === "Router"));
    // Anotar una lectura invalida y el mes pasado aparece calculado
    await c.saveReading(env, { month: prevMonthKey(), kwh: 300 });
    assert.equal(kv.map.has(`cache:powerMonth:${monthKey()}`), false, "lectura: caché borrada");
    const withReading = await c.powerMonth(env);
    assert.equal(withReading.past[0].month, prevMonthKey());
    assert.equal(withReading.past[0].kwh, 300);
    // dirty (energía medida nueva): la vía frecuente sirve lo guardado…
    await markPowerMonthStale(env, monthKey());
    const before = counter.n;
    const stale = await c.powerMonthCached(env);
    assert.equal(stale.current.kr, withReading.current.kr);
    assert.equal(counter.n, before, "dirty no recalcula en el snapshot frecuente");
    // …pero la consulta directa sí recalcula y limpia el dirty
    await c.powerMonth(env);
    assert.ok(counter.n > before, "dirty recalcula en /api/power/month");
    const entry = JSON.parse(kv.map.get(`cache:powerMonth:${monthKey()}`));
    assert.equal(entry.dirty, undefined);
    // Pasada la ventana fresca, también la vía frecuente recalcula (máx. cada 2 h)
    entry.at -= c.POWER_MONTH_FRESH_MS + 1000;
    kv.map.set(`cache:powerMonth:${monthKey()}`, JSON.stringify(entry));
    const before2 = counter.n;
    await c.powerMonthCached(env);
    assert.ok(counter.n > before2, "vencida la ventana fresca se recalcula una vez");
  } finally { restore(); }
});

test("energySummary: caché 60 s invalidada por un reporte nuevo", async () => {
  const le = await import("../src/lightenergy.js");
  const kv = fakeKv();
  const env = { NEXUS_KV: kv };
  let gets = 0;
  const origGet = kv.get.bind(kv);
  kv.get = async (...a) => { gets++; return origGet(...a); };
  const prevFetch = global.fetch;
  global.fetch = async () => { throw new Error("sin red"); }; // getPower falla: se usa el último precio
  try {
    await le.trackEnergy(env, { bulb1: 1000 }); // primer reporte: fija el contador
    const s1 = await le.energySummary(env);
    const getsAfterFirst = gets;
    const s2 = await le.energySummary(env);
    assert.deepEqual(s2, s1);
    assert.equal(gets, getsAfterFirst, "segunda lectura dentro de 60 s: sin KV");
    await le.trackEnergy(env, { bulb1: 1100 }); // +100 Wh medidos
    const s3 = await le.energySummary(env);
    assert.ok(gets > getsAfterFirst, "reporte nuevo invalida la caché");
    assert.equal(s3.month.kwh, 0.1);
  } finally { global.fetch = prevFetch; }
});
