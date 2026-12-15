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

// ── Nombre + «Sin conexión» con bordes (validación real 1.41.1) ─────────────────────────────
const boxesOf = (items, lay) => {
  const out = [];
  for (const it of items) {
    const v = lay.get(it.id);
    if (it.text && (v.pos === "below" || v.pos === "above")) out.push({ id: it.id, kind: "name", b: G.textBox(it.x + v.dx, it.y + v.dy, it.text, G.NAME) });
    if (it.state) { assert.ok(v.state, `${it.id}: el estado nunca se oculta`); out.push({ id: it.id, kind: "state", b: G.textBox(it.x + v.state.dx, it.y + v.state.dy, it.state, G.STATE) }); }
  }
  return out;
};
const hits = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
const dotBox = (it) => ({ x0: it.x - 2.2, x1: it.x + 2.2, y0: it.y - 2.2, y1: it.y + 2.2 });
const inRoom = (b, r) => b.x0 >= r.x && b.x1 <= r.x + r.w && b.y0 >= r.y && b.y1 <= r.y + r.h;

// Plano alto tipo 100×90: Cocina con tres luces sin conexión en diagonal, la última cerca del
// borde de abajo; justo debajo empieza Recibidor con su título; Salón a la derecha
const cocina = room("Cocina", 32, 1, 34, 32), recibidor = room("Recibidor", 49, 34, 12, 23), salon = room("Salón", 62, 35, 29, 47);
const ROOMS = [cocina, recibidor, salon];
const kitchenItems = () => [
  { id: "c1", x: 45, y: 11, text: "1", state: "Sin conexión", area: G.roomArea(cocina) },
  { id: "c2", x: 51, y: 17, text: "2", state: "Sin conexión", area: G.roomArea(cocina) },
  { id: "c3", x: 57, y: 27, text: "3", state: "Sin conexión", area: G.roomArea(cocina) },
  { id: "d", x: 59, y: 9, text: "Hervidor", area: G.roomArea(cocina) },
  { id: "t", x: 39, y: 23, text: "Termo", area: G.roomArea(cocina) },
];

test("etiquetas: caso Cocina — «Sin conexión» no toca otra luz, ni el título de Recibidor, ni sale de la habitación", () => {
  const items = kitchenItems();
  const lay = G.labelLayout(items, { obstacles: G.roomObstacles(ROOMS), bounds: G.viewBox({ width: 100, height: 60, rooms: ROOMS }, items) });
  const boxes = boxesOf(items, lay);
  const titles = G.roomObstacles(ROOMS);
  for (const { id, kind, b } of boxes) {
    for (const other of items) assert.ok(!hits(b, dotBox(other)), `${id} ${kind} toca la luz ${other.id}`);
    for (const t of titles) assert.ok(!hits(b, t), `${id} ${kind} toca un nombre o candado`);
    assert.ok(inRoom(b, cocina), `${id} ${kind} se sale de Cocina: ${JSON.stringify(b)}`);
  }
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) assert.ok(!hits(boxes[i].b, boxes[j].b), `${boxes[i].id}/${boxes[j].id} encimados`);
});

test("etiquetas: nombre largo cerca del borde se corre hacia adentro o se oculta, nunca se sale", () => {
  const items = [{ id: "e", x: 66, y: 75, text: "Enchufe lámpara y estante", area: G.roomArea(salon) }];
  const lay = G.labelLayout(items, { obstacles: G.roomObstacles(ROOMS) });
  const v = lay.get("e");
  assert.notEqual(v.pos, "hidden", "cabe corrido hacia adentro");
  const b = G.textBox(66 + v.dx, 75 + v.dy, items[0].text, G.NAME);
  assert.ok(inRoom(b, salon), JSON.stringify(b));
  assert.ok(v.dx > 0, "se corrió hacia adentro (a la derecha)");
  // Más largo que la habitación: oculto, no afuera
  const huge = [{ id: "h", x: 66, y: 40, text: "Un nombre larguísimo que no cabe en esta pieza", area: G.roomArea(recibidor) }];
  assert.equal(G.labelLayout(huge).get("h").pos, "hidden");
});

test("etiquetas: varias luces sin conexión juntas — ningún estado se encima con puntos, nombres, candados o títulos", () => {
  // 6 luces a 12 × 11 unidades (≈ la separación del plano real a escala de tablet)
  const r = room("Dormitorio", 10, 10, 42, 30);
  const items = [];
  for (let k = 0; k < 6; k++) items.push({ id: "o" + k, x: 18 + (k % 3) * 12, y: 19 + Math.floor(k / 3) * 11, text: String(k + 1), state: "Sin conexión", area: G.roomArea(r) });
  const obstacles = G.roomObstacles([r]);
  const lay = G.labelLayout(items, { obstacles });
  const boxes = boxesOf(items, lay);
  for (const { id, kind, b } of boxes) {
    for (const other of items) assert.ok(!hits(b, dotBox(other)), `${id} ${kind} toca ${other.id}`);
    for (const t of obstacles) assert.ok(!hits(b, t), `${id} ${kind} toca nombre o candado`);
    assert.ok(inRoom(b, r), `${id} ${kind} fuera`);
  }
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) assert.ok(!hits(boxes[i].b, boxes[j].b), `${boxes[i].id}/${boxes[j].id}`);
});

test("etiquetas: «Sin conexión» se ve aunque no quede ningún lugar libre", () => {
  const r = room("Closet", 0, 0, 8, 8);
  const lay = G.labelLayout([{ id: "x", x: 4, y: 4, text: "Luz", state: "Sin conexión", area: G.roomArea(r) }]);
  assert.ok(lay.get("x").state, "estado siempre presente");
  assert.equal(lay.get("x").pos, "hidden", "el nombre cede su lugar");
});

test("etiquetas: determinista — mismo plano, mismas posiciones, en cualquier orden de entrada", () => {
  const items = kitchenItems(), opts = { obstacles: G.roomObstacles(ROOMS) };
  const a = G.labelLayout(items, opts), b = G.labelLayout(items.slice().reverse(), opts), c = G.labelLayout(kitchenItems(), opts);
  const flat = (m) => JSON.stringify([...m.entries()].sort());
  assert.equal(flat(a), flat(b));
  assert.equal(flat(a), flat(c));
});

test("etiquetas: al correr un texto hacia adentro nunca queda sobre su propio punto", () => {
  const r = room("Cocina", 32, 1, 34, 32);
  const items = [
    { id: "c2", x: 51, y: 17, text: "2", state: "Sin conexión", area: G.roomArea(r) },
    { id: "c3", x: 57, y: 27, text: "3", state: "Sin conexión", area: G.roomArea(r) },
    { id: "pd", x: 59, y: 9, text: "Hervidor", area: G.roomArea(r) },
  ];
  const lay = G.labelLayout(items, { obstacles: G.roomObstacles([r]) });
  for (const { id, kind, b } of boxesOf(items, lay)) {
    for (const other of items) assert.ok(!hits(b, dotBox(other)), `${id} ${kind} toca el punto de ${other.id}`);
    assert.ok(inRoom(b, r), `${id} ${kind} fuera`);
  }
});
