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
  const lay = G.labelLayout(items);
  const boxes = items.filter((it) => ["below", "above"].includes(where.get(it.id))).map((it) => G.textBox(it.x + lay.get(it.id).dx, it.y + lay.get(it.id).dy, lay.get(it.id).lines, G.NAME));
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
    if (it.text && (v.pos === "below" || v.pos === "above")) out.push({ id: it.id, kind: "name", b: G.textBox(it.x + v.dx, it.y + v.dy, v.lines, G.NAME) });
    if (it.state) { assert.ok(v.state, `${it.id}: el estado nunca se oculta`); out.push({ id: it.id, kind: "state", b: G.textBox(it.x + v.state.dx, it.y + v.state.dy, v.state.lines, G.STATE, true) }); }
  }
  return out;
};
const hits = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
const dotBox = (it) => ({ x0: it.x - G.VIS, x1: it.x + G.VIS, y0: it.y - G.VIS, y1: it.y + G.VIS }); // halo, anillo e insignia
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
  const b = G.textBox(66 + v.dx, 75 + v.dy, v.lines, G.NAME);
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

// ── 1.41.3: respiro, bloque nombre+estado, nombres largos, enchufes y resumen lateral ──────────
const gapOf = (a, b) => Math.max(a.x0 - b.x1, b.x0 - a.x1, a.y0 - b.y1, b.y0 - a.y1);
const denseKitchen = () => [
  { id: "c1", x: 45, y: 11, text: "1", state: "Sin conexión", area: G.roomArea(cocina) },
  { id: "c2", x: 51, y: 17, text: "2", state: "Sin conexión", area: G.roomArea(cocina) },
  { id: "c3", x: 57, y: 27, text: "3", state: "Sin conexión", area: G.roomArea(cocina) },
  { id: "h", x: 59, y: 9, text: "Hervidor", area: G.roomArea(cocina) },
  { id: "t", x: 39, y: 23, text: "Termo", area: G.roomArea(cocina) },
];

test("respiro: entre textos, y entre texto y halo/anillo/insignia ajenos, queda al menos BREATH", () => {
  const items = denseKitchen();
  const lay = G.labelLayout(items, { obstacles: G.roomObstacles(ROOMS) });
  const boxes = boxesOf(items, lay);
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    if (boxes[i].id === boxes[j].id) continue; // nombre y estado de la misma luz van juntos a propósito
    assert.ok(gapOf(boxes[i].b, boxes[j].b) >= G.BREATH - 1e-6, `${boxes[i].id}/${boxes[j].id}: ${gapOf(boxes[i].b, boxes[j].b)}`);
  }
  for (const { id, b } of boxes) for (const o of items) if (o.id !== id) assert.ok(gapOf(b, dotBox(o)) >= G.BREATH - 1e-6, `${id} cerca de ${o.id}`);
  for (const { id, b } of boxes) for (const t of G.roomObstacles(ROOMS)) assert.ok(gapOf(b, t) >= G.BREATH - 1e-6, `${id} cerca de título/candado`);
  for (const { id, b } of boxes) assert.ok(b.x0 >= cocina.x + G.EDGE - 1e-6 && b.x1 <= cocina.x + cocina.w - G.EDGE + 1e-6 && b.y1 <= cocina.y + cocina.h - G.EDGE + 1e-6, `${id} pegado al borde`);
});

test("texto contra su propio aparato: cerca (asociado) pero sin tocar el halo/anillo/insignia", () => {
  const items = denseKitchen();
  const lay = G.labelLayout(items, { obstacles: G.roomObstacles(ROOMS) });
  for (const { id, b } of boxesOf(items, lay)) {
    const it = items.find((x) => x.id === id), g = gapOf(b, dotBox(it));
    assert.ok(g >= 0.5 && g <= 4, `${id}: separación con su aparato ${g}`);
  }
});

test("bloque: con espacio, nombre y «Sin conexión» van juntos del mismo lado (estado bajo el nombre)", () => {
  const r = room("Pieza", 0, 0, 40, 30);
  const lay = G.labelLayout([{ id: "a", x: 20, y: 10, text: "Lámpara", state: "Sin conexión", area: G.roomArea(r) }]);
  const v = lay.get("a");
  assert.equal(v.pos, "below");
  assert.ok(v.state.dy > v.dy, "el estado queda debajo del nombre");
  assert.equal(v.state.dx, v.dx, "alineados");
  assert.ok(v.state.dy - v.dy < G.NAME * 2.2, "pegados como bloque");
});

test("bloque: sin espacio para el bloque, gana el estado (el número corto se oculta) y queda junto a su luz", () => {
  const items = denseKitchen();
  const lay = G.labelLayout(items, { obstacles: G.roomObstacles(ROOMS) });
  for (const it of items.filter((x) => x.state)) {
    const v = lay.get(it.id), sb = G.textBox(it.x + v.state.dx, it.y + v.state.dy, v.state.lines, G.STATE, true);
    const c = { x: (sb.x0 + sb.x1) / 2, y: (sb.y0 + sb.y1) / 2 };
    const nearest = items.slice().sort((a, b) => Math.hypot(a.x - c.x, a.y - c.y) - Math.hypot(b.x - c.x, b.y - c.y))[0];
    assert.equal(nearest.id, it.id, `«Sin conexión» de ${it.id} parece de ${nearest.id}`);
  }
});

test("nombres largos: se parten en dos líneas parejas cuando así caben, con la caja de las dos líneas", () => {
  assert.deepEqual(G.splitName("Lámpara y estante"), ["Lámpara", "y estante"]);
  assert.equal(G.splitName("Termo"), null);
  const r = room("Angosta", 0, 0, 16, 30);
  const lay = G.labelLayout([{ id: "x", x: 8, y: 8, text: "Lámpara y estante", area: G.roomArea(r) }]);
  const v = lay.get("x");
  assert.equal(v.lines.length, 2, "una línea no cabe en 16 de ancho");
  const b = G.textBox(8 + v.dx, 8 + v.dy, v.lines, G.NAME);
  assert.ok(b.y1 - b.y0 > G.NAME * 1.9, "reserva el alto de las dos líneas");
  assert.ok(inRoom(b, r));
  // Si cabe en una línea, una línea
  assert.equal(G.labelLayout([{ id: "y", x: 30, y: 8, text: "Lámpara y estante" }]).get("y").lines.length, 1);
});

test("enchufes: el plano no repite «Enchufe» (solo presentación)", () => {
  assert.equal(G.plainName("Enchufe lámpara y estante", true), "Lámpara y estante");
  assert.equal(G.plainName("Enchufe de la cocina", true), "Cocina");
  assert.equal(G.plainName("enchufe del patio", true), "Patio");
  assert.equal(G.plainName("Termo", true), "Termo");
  assert.equal(G.plainName("Enchufe", true), "Enchufe", "si no queda nada, se deja igual");
  assert.equal(G.plainName("Enchufe lámpara", false), "Enchufe lámpara", "a una luz no se le cambia");
  const saved = { name: "Enchufe lámpara y estante" };
  G.plainName(saved.name, true);
  assert.equal(saved.name, "Enchufe lámpara y estante", "el nombre guardado no cambia");
});

test("resumen lateral: solo cuando un plano alto/en L deja franja libre, sin achicar el dibujo", () => {
  // Tablet real ≈ 1320×606 px de escenario: plano alto 92×85 → sobra a los lados
  const tall = G.sidePanel({ w: 1320, h: 606 }, { w: 92.4, h: 84.8 });
  assert.equal(tall.show, true);
  assert.ok(tall.width >= 210 && tall.width <= 320);
  assert.ok(1320 - tall.width - 16 >= tall.drawnW, "el plano conserva su tamaño");
  // Plano que llena la hoja (proporción del escenario): sin resumen
  assert.equal(G.sidePanel({ w: 1170, h: 680 }, { w: 100.4, h: 61.5 }).show, false);
  // Sin medidas: nada
  assert.equal(G.sidePanel({ w: 0, h: 0 }, { w: 10, h: 10 }).show, false);
});

test("tamaños sincronizados: CSS de nombre y estado = constantes de plangeom", () => {
  const css = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "public", "css", "app.css"), "utf8");
  assert.match(css, new RegExp(`\\.plan \\.lamp-name \\{[^}]*font-size: ${G.NAME}px`));
  assert.match(css, new RegExp(`\\.plan \\.lamp-state \\{[^}]*font-size: ${G.STATE}px`));
});

// ── 1.41.4: habitaciones más grandes y separadas (solo para mirar) ─────────────────────────────
const L_PLAN = () => ({ width: 100, height: 90, rooms: [
  room("Pieza A", 1, 1, 30, 32), room("Cocina", 32, 1, 34, 32), room("Pieza B", 67, 1, 24, 32),
  room("Entrada", 49, 34, 12, 23), room("Baño", 49, 58, 12, 23), room("Living", 62, 35, 29, 47),
], marks: { a: { x: 45, y: 11 }, b: { x: 75, y: 60 }, c: { x: 55, y: 70 } } });
const roomsGap = (rs) => {
  let m = Infinity;
  for (let i = 0; i < rs.length; i++) for (let j = i + 1; j < rs.length; j++) {
    const a = rs[i], b = rs[j];
    m = Math.min(m, Math.max(a.x - (b.x + b.w), b.x - (a.x + a.w), a.y - (b.y + b.h), b.y - (a.y + a.h)));
  }
  return m;
};
const scaleIn = (vb, aspect) => Math.min(aspect / vb.w, 1 / vb.h);

test("distribución: las habitaciones quedan separadas por un pasillo y no se encima ninguna", () => {
  const p = L_PLAN();
  assert.ok(roomsGap(p.rooms) <= 1, "el plano de ejemplo tiene habitaciones casi pegadas");
  for (const aspect of [1.93, 1.6, 1.0]) {
    const a = G.arrange(p, aspect);
    assert.ok(roomsGap(a.plan.rooms) >= G.ROOM_GAP - 1e-6, `pasillo con aspecto ${aspect}: ${roomsGap(a.plan.rooms)}`);
  }
});

test("distribución: en pantalla ancha un plano en L pone sus filas lado a lado y se ve más grande", () => {
  const p = L_PLAN(), a = G.arrange(p, 1.93);
  assert.equal(a.sideBySide, true);
  const before = scaleIn(G.viewBox(p, Object.values(p.marks)), 1.93), after = scaleIn(G.viewBox(a.plan, Object.values(p.marks).map(a.point)), 1.93);
  assert.ok(after / before > 1.1, `crece ${(after / before).toFixed(2)}×`);
  // En una pantalla cuadrada no conviene: conserva la forma real (solo separa)
  assert.equal(G.arrange(p, 1.0).sideBySide, false);
});

test("distribución: cada habitación conserva tamaño y forma, y cada luz sigue dentro de su habitación", () => {
  const p = L_PLAN(), a = G.arrange(p, 1.93);
  p.rooms.forEach((r, i) => { assert.equal(a.plan.rooms[i].w, r.w); assert.equal(a.plan.rooms[i].h, r.h); assert.equal(a.plan.rooms[i].name, r.name); });
  const inside = (pl, q) => pl.rooms.find((r) => q.x >= r.x && q.x <= r.x + r.w && q.y >= r.y && q.y <= r.y + r.h);
  for (const q of Object.values(p.marks)) assert.equal(inside(a.plan, a.point(q)).name, inside(p, q).name);
});

test("distribución: no toca lo guardado y es determinista", () => {
  const p = L_PLAN(), saved = JSON.stringify(p);
  const a1 = G.arrange(p, 1.93), a2 = G.arrange(L_PLAN(), 1.93);
  assert.equal(JSON.stringify(p), saved, "plan y marcas guardados intactos");
  assert.deepEqual(a1.plan.rooms, a2.plan.rooms);
  // Una sola habitación o sin habitaciones: igual que antes
  assert.equal(G.arrange({ rooms: [room("Única", 0, 0, 10, 10)] }, 2).moved, false);
  assert.equal(G.arrange({}, 2).moved, false);
});

// ── 1.41.5: las habitaciones sin aparatos no se dibujan; forma real con pasillo ───────────────
test("habitaciones vacías: no se dibujan al mirar, pero no se borran", () => {
  const p = L_PLAN(), saved = JSON.stringify(p);
  const shown = G.withDevices(p, Object.values(p.marks));
  assert.deepEqual(shown.rooms.map((r) => r.name), ["Cocina", "Baño", "Living"]);
  assert.ok(!shown.rooms.some((r) => r.name === "Entrada"), "la entrada sin aparatos no se dibuja");
  assert.ok(!shown.rooms.some((r) => r.name === "Pieza B"), "una pieza sin aparatos tampoco");
  assert.ok(shown.rooms.some((r) => r.name === "Baño"), "el baño con un aparato sí");
  assert.equal(JSON.stringify(p), saved, "lo guardado no cambia");
  // Sin aparatos en ninguna, o con aparatos en todas: el plano tal cual
  assert.equal(G.withDevices(p, []), p);
  assert.equal(G.withDevices({ rooms: [room("X", 0, 0, 10, 10)] }, [{ x: 5, y: 5 }]).rooms.length, 1);
});

test("forma real: con rows:false solo se agrega el pasillo, nunca se reordenan las filas", () => {
  const p = L_PLAN(), a = G.arrange(G.withDevices(p, Object.values(p.marks)), 1.93, { rows: false });
  assert.equal(a.sideBySide, false);
  assert.ok(roomsGap(a.plan.rooms) >= G.ROOM_GAP - 1e-6);
  // El orden relativo (izquierda/derecha, arriba/abajo) se conserva
  const by = (n, pl) => pl.rooms.find((r) => r.name === n);
  assert.ok(by("Cocina", a.plan).y + by("Cocina", a.plan).h < by("Living", a.plan).y, "el living sigue debajo");
});

// ── 1.41.6: baldosas iguales que llenan el espacio ─────────────────────────────────────────────
const FOUR = () => ({ width: 100, height: 90, rooms: [
  room("Pieza A", 1, 1, 30, 32), room("Cocina", 32, 1, 34, 32), room("Pieza B", 67, 1, 24, 32), room("Living", 62, 35, 29, 47),
], marks: { a: { x: 10, y: 20 }, c: { x: 45, y: 11 }, b: { x: 75, y: 10 }, l: { x: 75, y: 60 } } });

test("baldosas: 4 habitaciones → 2×2 iguales que llenan el espacio, con pasillo", () => {
  const g = G.grid(FOUR(), 1.48);
  assert.equal(g.cols, 2); assert.equal(g.rows, 2);
  const rs = g.plan.rooms;
  for (const r of rs) { assert.equal(r.w, rs[0].w); assert.equal(r.h, rs[0].h); }
  assert.ok(roomsGap(rs) >= G.ROOM_GAP - 1e-6);
  // Llenan: ancho y alto usados casi completos
  const x1 = Math.max(...rs.map((r) => r.x + r.w)), y1 = Math.max(...rs.map((r) => r.y + r.h));
  assert.ok(Math.abs(g.plan.width - x1 - G.ROOM_GAP) < 0.05 && Math.abs(g.plan.height - y1 - G.ROOM_GAP) < 0.05);
  assert.ok(Math.abs(g.plan.width / g.plan.height - 1.48) < 0.01, "toma la forma del espacio disponible");
});

test("baldosas: orden de lectura de la casa y cada aparato dentro de su habitación", () => {
  const p = FOUR(), g = G.grid(p, 1.48);
  assert.deepEqual(g.plan.rooms.map((r) => r.name), ["Pieza A", "Cocina", "Pieza B", "Living"]);
  const tileOf = (q) => g.plan.rooms.find((r) => q.x > r.x && q.x < r.x + r.w && q.y > r.y && q.y < r.y + r.h);
  const want = { a: "Pieza A", c: "Cocina", b: "Pieza B", l: "Living" };
  for (const [k, q] of Object.entries(p.marks)) {
    const t = tileOf(g.point(q));
    assert.equal(t && t.name, want[k], k);
    assert.ok(g.point(q).y >= t.y + 7 - 1e-6, `${k}: deja lugar al nombre y candado`);
  }
});

test("baldosas: espacio angosto o alto elige otra grilla; impar centra la última fila; lo guardado no cambia", () => {
  const p = FOUR(), saved = JSON.stringify(p);
  const tall = G.grid(p, 0.5);
  assert.ok(tall.rows >= tall.cols, "en un espacio alto, más filas");
  const three = G.grid({ rooms: p.rooms.slice(0, 3) }, 1.48);
  assert.ok(three.plan.rooms.length === 3);
  if (three.rows > 1) {
    const last = three.plan.rooms[2], W = three.plan.width;
    assert.ok(Math.abs(last.x + last.w / 2 - W / 2) < 0.05, "última fila centrada");
  }
  assert.equal(JSON.stringify(p), saved);
  assert.equal(G.grid({ rooms: [] }, 1.5), null);
});

// ── 1.41.7: ubicar luces sobre las baldosas (baldosa → plano real) ────────────────────────────
const SIX = () => ({ width: 100, height: 90, rooms: [
  room("Pieza A", 1, 1, 30, 32), room("Cocina", 32, 1, 34, 32), room("Pieza B", 67, 1, 24, 32),
  room("Entrada", 49, 34, 12, 23), room("Aseo", 49, 58, 12, 23), room("Living", 62, 35, 29, 47),
], marks: { a: { x: 10, y: 20 }, c: { x: 45, y: 11 }, b: { x: 75, y: 10 }, l: { x: 75, y: 60 } } });
const gridOf = (p) => G.grid(G.withDevices(p, Object.values(p.marks)), 1.48);

test("ubicar: con 6 recintos guardados y 2 vacíos, se ven y se ubican solo 4 baldosas", () => {
  const g = gridOf(SIX());
  assert.deepEqual(g.plan.rooms.map((r) => r.name), ["Pieza A", "Cocina", "Pieza B", "Living"]);
  for (const t of g.plan.rooms) {
    const c = { x: t.x + t.w / 2, y: t.y + t.h / 2 }, r = g.unpoint(c);
    assert.ok(r && !["Entrada", "Aseo"].includes(r.room.name), "nunca cae en un recinto vacío");
  }
});

test("ubicar: ida y vuelta baldosa ↔ plano real dentro de tolerancia", () => {
  const p = SIX(), g = gridOf(p);
  for (const q of Object.values(p.marks)) {
    const back = g.unpoint(g.point(q));
    assert.ok(Math.abs(back.x - q.x) < 0.15 && Math.abs(back.y - q.y) < 0.15, JSON.stringify([q, back]));
  }
  for (const t of g.plan.rooms) for (const [fx, fy] of [[0.3, 0.4], [0.7, 0.8], [0.5, 0.5]]) {
    const q = { x: t.x + 4 + fx * (t.w - 8), y: t.y + 7 + fy * (t.h - 11) };
    const again = g.point(g.unpoint(q));
    assert.ok(Math.abs(again.x - q.x) < 0.5 && Math.abs(again.y - q.y) < 0.5, JSON.stringify([q, again]));
  }
});

test("ubicar: soltar en otra baldosa cae dentro de esa habitación real; bordes no se salen", () => {
  const p = SIX(), g = gridOf(p);
  const inRoom2 = (q, r) => q.x > r.x && q.x < r.x + r.w && q.y > r.y && q.y < r.y + r.h;
  for (const t of g.plan.rooms) {
    const src = p.rooms.find((r) => r.name === t.name);
    // centro, esquinas de la baldosa (incluido el borde y la franja del título)
    for (const q of [{ x: t.x + t.w / 2, y: t.y + t.h / 2 }, { x: t.x, y: t.y }, { x: t.x + t.w, y: t.y + t.h }, { x: t.x + 1, y: t.y + 2 }, { x: t.x + t.w - 0.1, y: t.y + t.h / 2 }]) {
      const r = g.unpoint(q);
      assert.equal(r.room.name, t.name);
      assert.ok(inRoom2(r, src), `${t.name}: ${JSON.stringify(q)} → ${r.x},${r.y}`);
    }
  }
});

test("ubicar: soltar en el pasillo o fuera de las baldosas no cambia nada", () => {
  const g = gridOf(SIX()), [a, b] = g.plan.rooms;
  assert.equal(g.unpoint({ x: (a.x + a.w + b.x) / 2, y: a.y + a.h / 2 }), null, "pasillo entre baldosas");
  assert.equal(g.unpoint({ x: -5, y: 10 }), null);
  assert.equal(g.unpoint({ x: g.plan.width + 1, y: 10 }), null);
  assert.equal(g.unpoint({ x: 10, y: g.plan.height - 0.5 }), null, "margen inferior");
  assert.equal(g.unpoint(null), null);
});

test("ubicar: con el conjunto congelado, mover el último aparato no hace desaparecer la baldosa", () => {
  const p = SIX();
  const frozen = new Set(G.withDevices(p, Object.values(p.marks)).rooms);
  // La única luz de Pieza B se mueve a Cocina
  p.marks.b = { x: 50, y: 20 };
  const live = G.withDevices(p, Object.values(p.marks)).rooms.map((r) => r.name);
  assert.ok(!live.includes("Pieza B"), "sin congelar, la baldosa desaparecería");
  const g = G.grid({ ...p, rooms: p.rooms.filter((r) => frozen.has(r)) }, 1.48);
  assert.deepEqual(g.plan.rooms.map((r) => r.name), ["Pieza A", "Cocina", "Pieza B", "Living"]);
});
