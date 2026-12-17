// Backend 1.42.0 bloque B: primitivas de caché (coalescing, stale, limitadores)
const { test } = require("node:test");
const assert = require("node:assert/strict");
const load = () => import("../src/cache.js");

test("coalescer: N llamadas a la vez = 1 trabajo, mismo resultado", async () => {
  const { createCoalescer } = await load();
  const c = createCoalescer();
  let runs = 0;
  const fn = async () => { runs++; await new Promise((r) => setTimeout(r, 20)); return 42; };
  const out = await Promise.all([c.run("k", fn), c.run("k", fn), c.run("k", fn)]);
  assert.deepEqual(out, [42, 42, 42]);
  assert.equal(runs, 1);
  assert.equal(await c.run("k", fn), 42, "terminada la anterior, vuelve a ejecutar");
  assert.equal(runs, 2);
  await assert.rejects(Promise.all([c.run("e", async () => { throw new Error("x"); })]));
  assert.equal(c.size, 0, "el error no queda en curso");
});

test("TtlCache: fresco no recarga, vencido recarga, error sirve stale acotado", async () => {
  const { TtlCache } = await load();
  let now = 1000;
  const cache = new TtlCache({ ttlMs: 100, staleMs: 1000, now: () => now });
  let runs = 0;
  const ok = async () => ++runs;
  assert.deepEqual(await cache.get("a", ok), { data: 1, stale: false });
  now += 50;
  assert.deepEqual(await cache.get("a", ok), { data: 1, stale: false });
  assert.equal(runs, 1);
  now += 100; // vencido
  assert.deepEqual(await cache.get("a", async () => { throw new Error("externo caído"); }), { data: 1, stale: true });
  now += 2000; // fuera de la ventana stale: el error se propaga
  await assert.rejects(cache.get("a", async () => { throw new Error("externo caído"); }), /externo caído/);
  assert.deepEqual(await cache.get("a", ok), { data: 2, stale: false }, "el error no se cacheó");
});

test("limitador serie: orden preservado y arranques separados", async () => {
  const { createSerialLimiter } = await load();
  const limiter = createSerialLimiter(30);
  const starts = [];
  const job = (n) => limiter.schedule(async () => { starts.push([n, Date.now()]); await new Promise((r) => setTimeout(r, 5)); return n; });
  assert.deepEqual(await Promise.all([job(1), job(2), job(3)]), [1, 2, 3]);
  assert.deepEqual(starts.map(([n]) => n), [1, 2, 3]);
  assert.ok(starts[1][1] - starts[0][1] >= 25, "segundo arranque separado del primero");
  assert.ok(starts[2][1] - starts[1][1] >= 25, "tercer arranque separado del segundo");
  // Un fallo no bloquea la cola
  await assert.rejects(limiter.schedule(async () => { throw new Error("x"); }));
  assert.equal(await limiter.schedule(async () => "sigue"), "sigue");
});

test("ventana deslizante: tope por ventana y se libera al pasar", async () => {
  const { createWindowLimiter } = await load();
  let now = 0;
  const w = createWindowLimiter({ windowMs: 1000, max: 2, now: () => now });
  assert.equal(w.tryAcquire(), true);
  assert.equal(w.tryAcquire(), true);
  assert.equal(w.tryAcquire(), false);
  now += 1001;
  assert.equal(w.tryAcquire(), true);
});
