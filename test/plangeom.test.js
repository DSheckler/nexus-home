// Geometría del plano: recorte del dibujo, ubicación automática y etiquetas (sin pantalla)
const { test } = require("node:test");
const assert = require("node:assert/strict");
const G = require("../public/js/plangeom.js");

const room = (name, x, y, w, h) => ({ name, x, y, w, h });
const contains = (vb, x0, y0, x1, y1) => vb.x <= x0 + 1e-9 && vb.y <= y0 + 1e-9 && vb.x + vb.w >= x1 - 1e-9 && vb.y + vb.h >= y1 - 1e-9;

test("recorte: plano con márgenes vacíos se ajusta a las habitaciones con un margen pequeño", () => {
  const plan = { width: 100, height: 60, rooms: [room("A", 20, 15, 30, 20), room("B", 51, 15, 20, 20)] };
  const vb = G.viewBox(plan, []);
  assert.deepEqual(vb, { x: 20 - G.PAD, y: 15 - G.PAD, w: 51 + G.PAD * 2, h: 20 + G.PAD * 2 });
  assert.ok(vb.w < 60 && vb.h < 25, "se descarta el aire vacío del lienzo");
});

test("recorte: plano que llena el lienzo queda prácticamente igual", () => {
  const plan = { width: 100, height: 60, rooms: [room("A", 0, 0, 50, 60), room("B", 50, 0, 50, 60)] };
  const vb = G.viewBox(plan, []);
  assert.ok(Math.abs(vb.w - 100) <= 3 && Math.abs(vb.h - 60) <= 3, JSON.stringify(vb));
  assert.ok(contains(vb, 0, 0, 100, 60));
});

test("recorte: una sola habitación, y sin habitaciones el lienzo completo", () => {
  assert.deepEqual(G.viewBox({ width: 100, height: 60, rooms: [room("A", 10, 10, 20, 10)] }, []), { x: 8.8, y: 8.8, w: 22.4, h: 12.4 });
  assert.deepEqual(G.viewBox({ width: 80, height: 50, rooms: [] }, []), { x: 0, y: 0, w: 80, h: 50 });
  assert.deepEqual(G.viewBox({ width: 80, height: 50, rooms: [{ name: "mal", x: "a", y: 1, w: -3, h: 2 }] }, []), { x: 0, y: 0, w: 80, h: 50 }, "datos malos: lienzo completo");
});

test("recorte: habitaciones en los bordes y marcas cerca del borde no se cortan", () => {
  const plan = { width: 100, height: 60, rooms: [room("A", 0, 0, 100, 60)] };
  const pts = [{ x: 1, y: 1 }, { x: 99, y: 59 }];
  const vb = G.viewBox(plan, pts);
  // El aparato entero (toque, halo, insignia y etiqueta debajo) queda dentro del dibujo
  for (const p of pts) assert.ok(contains(vb, p.x - G.LAMP.left, p.y - G.LAMP.top, p.x + G.LAMP.right, p.y + G.LAMP.bottom), JSON.stringify(vb));
  // Una marca lejos de las habitaciones también se ve (no se pierde una luz ubicada a mano)
  const vb2 = G.viewBox({ width: 100, height: 60, rooms: [room("A", 40, 20, 20, 20)] }, [{ x: 5, y: 5 }]);
  assert.ok(contains(vb2, 5 - G.LAMP.left, 5 - G.LAMP.top, 60, 40));
});

test("recorte: no cambia el plan guardado", () => {
  const plan = { width: 100, height: 60, rooms: [room("A", 20, 15, 30, 20)], marks: { a: { x: 25, y: 20 } } };
  const before = JSON.stringify(plan);
  G.viewBox(plan, Object.values(plan.marks));
  assert.equal(JSON.stringify(plan), before);
});

test("ubicación automática: muchas luces en una habitación quedan dentro, separadas, bajo el nombre y lejos del candado", () => {
  const r = room("Salón", 6, 5, 40, 26);
  for (const n of [1, 2, 3, 4, 6, 9, 12]) {
    const pts = G.autoLayout(r, n, G.roomChrome(r));
    assert.equal(pts.length, n);
    for (const p of pts) {
      assert.ok(p.x > r.x + 2 && p.x < r.x + r.w - 2 && p.y > r.y + 5.5 && p.y < r.y + r.h - 2, `${n}: ${JSON.stringify(p)}`);
      const lock = G.roomChrome(r).lock;
      assert.ok(Math.hypot(p.x - lock.x, p.y - lock.y) > 4.5, "no tapa el candado");
    }
    // Hasta 6 luces, separación cómoda; con 12 en 40×26 lo máximo posible sin que se toquen
    if (n > 1) assert.ok(G.minDistance(pts) >= (n <= 6 ? 8 : 5.5), `${n} luces: separación ${G.minDistance(pts)}`);
  }
  assert.deepEqual(G.autoLayout(r, 0), []);
});

test("candado: arriba a la derecha; en una habitación angosta baja para no tapar el nombre", () => {
  assert.equal(G.roomChrome(room("Cocina", 0, 0, 30, 20)).lock.corner, "top");
  const narrow = room("Dormitorio 2", 0, 0, 14, 20);
  assert.equal(G.roomChrome(narrow).lock.corner, "bottom");
  const pts = G.autoLayout(narrow, 3, G.roomChrome(narrow));
  const lock = G.roomChrome(narrow).lock;
  for (const p of pts) assert.ok(Math.hypot(p.x - lock.x, p.y - lock.y) > 4.5 && p.y < lock.y - 2, JSON.stringify(p));
});

test("etiquetas: sin vecinos van debajo; dos aparatos juntos alternan arriba/abajo; nunca se enciman", () => {
  const solo = G.labelPlan([{ id: "a", x: 10, y: 10, text: "1" }]);
  assert.equal(solo.get("a"), "below");
  const pair = G.labelPlan([{ id: "a", x: 10, y: 10, text: "Lámpara pie" }, { id: "b", x: 14, y: 15, text: "Lámpara mesa" }]);
  assert.notEqual(pair.get("a"), pair.get("b") === "hidden" ? "x" : pair.get("b"), "no quedan los dos en el mismo lado");
  // Fila apretada: ninguna etiqueta visible choca con otra
  const items = Array.from({ length: 6 }, (_, i) => ({ id: "l" + i, x: 10 + i * 2.5, y: 20, text: "Luz " + (i + 1) }));
  const where = G.labelPlan(items);
  const boxes = items.filter((it) => ["below", "above"].includes(where.get(it.id))).map((it) => {
    const w = G.textWidth(it.text, 1.8) + 0.4, dy = where.get(it.id) === "below" ? 6.4 : -4.1;
    return { x0: it.x - w / 2, x1: it.x + w / 2, y0: it.y + dy - 1.6, y1: it.y + dy + 0.4 };
  });
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const a = boxes[i], b = boxes[j];
    assert.ok(!(a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1), "etiquetas encimadas");
  }
  assert.ok([...where.values()].includes("hidden"), "las que no caben se ocultan (se ven al enfocar o en edición)");
});

test("etiquetas: determinista, sin texto = none, y evita nombres de habitación", () => {
  const items = [{ id: "b", x: 20, y: 10, text: "2" }, { id: "a", x: 22, y: 10, text: "1" }, { id: "c", x: 50, y: 50, text: "" }];
  const w1 = G.labelPlan(items), w2 = G.labelPlan(items.slice().reverse());
  assert.deepEqual([...w1.entries()].sort(), [...w2.entries()].sort(), "mismo resultado en cualquier orden");
  assert.equal(w1.get("c"), "none");
  const r = room("Recibidor", 60, 26, 26, 28);
  const near = G.labelPlan([{ id: "t", x: 64, y: 21, text: "Termo" }], { obstacles: G.roomObstacles([r]) });
  assert.equal(near.get("t"), "above", "no tapa el nombre «Recibidor» que está justo debajo");
});
