// Backend 1.42.0 bloque B: puerta wake, /api/log con dedupe y cuota agrupada.
const { test } = require("node:test");
const assert = require("node:assert/strict");

test("wake gate: 1 en curso, hueco mínimo y tope por ventana", async () => {
  const { createWakeGate } = await import("../src/throttle.js");
  let now = 100000;
  const gate = createWakeGate({ maxPerWindow: 3, windowMs: 600000, minGapMs: 1500, now: () => now });
  assert.equal(gate.tryStart().ok, true);
  assert.deepEqual(gate.tryStart(), { ok: false, reason: "busy" }, "sin paralelismo");
  gate.finish();
  assert.deepEqual(gate.tryStart(), { ok: false, reason: "gap" }, "hueco mínimo entre fragmentos");
  now += 1500;
  assert.equal(gate.tryStart().ok, true); gate.finish();
  now += 1500;
  assert.equal(gate.tryStart().ok, true); gate.finish();
  now += 1500;
  assert.deepEqual(gate.tryStart(), { ok: false, reason: "rate" }, "tope por ventana");
  now += 600000;
  assert.equal(gate.tryStart().ok, true, "la ventana se libera");
});

test("log gate: dedupe exacto 5 min y tope de distintos por minuto", async () => {
  const { createClientLogGate } = await import("../src/throttle.js");
  let now = 0;
  const gate = createClientLogGate({ maxPerMinute: 2, now: () => now });
  assert.equal(gate.accept({ type: "error", msg: "x" }).ok, true);
  assert.deepEqual(gate.accept({ type: "error", msg: "x" }), { ok: false, deduped: true });
  assert.equal(gate.accept({ type: "error", msg: "y" }).ok, true);
  assert.deepEqual(gate.accept({ type: "error", msg: "z" }), { ok: false, dropped: true });
  now += 5 * 60 * 1000 + 1;
  assert.equal(gate.accept({ type: "error", msg: "x" }).ok, true, "pasado el dedupe se vuelve a guardar");
});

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

test("cuota: lo pequeño se agrupa, getUsage lo cuenta y lo inmediato lo arrastra", async () => {
  const usage = await import("../src/usage.js");
  usage._test.reset();
  const kv = fakeKv();
  const env = { NEXUS_KV: kv };
  for (let i = 0; i < 9; i++) await usage.addUsage(env, 2, { batchBelow: 20 });
  assert.equal(kv.puts.length, 0, "9 fragmentos wake sin escribir KV");
  assert.equal(await usage.getUsage(env), 18, "lo pendiente cuenta en el total local");
  await usage.addUsage(env, 2, { batchBelow: 20 });
  assert.equal(kv.puts.length, 1, "al juntar 20 se escribe una vez");
  assert.equal(await usage.getUsage(env), 20);
  await usage.addUsage(env, 5, { batchBelow: 20 });
  await usage.addUsage(env, 100); // inmediata: arrastra lo pendiente
  assert.equal(await usage.getUsage(env), 125);
  usage._test.reset();
});


// Nota: la ruta en src/index.js no se puede importar en Node (hub.js importa
// cloudflare:workers, preexistente), así que wake/log se prueban por su
// puerta y la cuota; el cableado de la ruta es fino y se revisa en el diff.
