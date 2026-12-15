// NEXUS Home - geometría del plano (solo cálculos, sin pantalla): recorte del dibujo, ubicación
// automática de aparatos sin marca y dónde va la etiqueta de cada aparato.
// Lo usan el plano de la tablet (lights.js) y el Plano de respaldo (home.js); se prueba en
// test/plangeom.test.js. Nunca cambia lo guardado: plan.rooms y plan.marks quedan tal cual.
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.NexusPlanGeom = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";
  const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);

  // Cuánto ocupa un aparato alrededor de su centro (toque, halo, insignia y etiqueta debajo)
  const LAMP = { left: 5.8, right: 5.8, top: 5.8, bottom: 9.6 };
  const PAD = 1.2; // margen alrededor de las habitaciones (borde y candados)

  // Caja que se dibuja: habitaciones + aparatos ubicados, con un margen pequeño.
  // Si ya llenan el lienzo el recorte es casi nulo; sin habitaciones, el lienzo entero.
  function viewBox(plan, points) {
    const W = Math.max(1, num(plan && plan.width, 100)), H = Math.max(1, num(plan && plan.height, 60));
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const r of (plan && plan.rooms) || []) {
      const x = num(r.x, NaN), y = num(r.y, NaN), w = num(r.w, NaN), h = num(r.h, NaN);
      if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) continue;
      x0 = Math.min(x0, x - PAD); y0 = Math.min(y0, y - PAD); x1 = Math.max(x1, x + w + PAD); y1 = Math.max(y1, y + h + PAD);
    }
    if (!Number.isFinite(x0)) return { x: 0, y: 0, w: W, h: H };
    for (const p of points || []) {
      const x = num(p && p.x, NaN), y = num(p && p.y, NaN);
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      x0 = Math.min(x0, x - LAMP.left); y0 = Math.min(y0, y - LAMP.top); x1 = Math.max(x1, x + LAMP.right); y1 = Math.max(y1, y + LAMP.bottom);
    }
    const r1 = (v) => Math.round(v * 10) / 10;
    return { x: r1(x0), y: r1(y0), w: r1(x1 - x0), h: r1(y1 - y0) };
  }
  const viewBoxAttr = (b) => `${b.x} ${b.y} ${b.w} ${b.h}`;

  // Ancho aproximado de un texto en unidades del plano (fuente Figtree)
  const textWidth = (s, size) => String(s || "").length * size * 0.56;

  // Nombre de la habitación arriba a la izquierda y candado arriba a la derecha.
  // En una habitación angosta el candado baja a la esquina inferior para no tapar el nombre.
  const NAME_SIZE = 2.2, LOCK_R = 2.5;
  function roomChrome(r) {
    const nameW = textWidth(r.name, NAME_SIZE);
    const top = 1.6 + nameW + 1.2 <= r.w - 2 * LOCK_R - 1.6;
    return { lock: top ? { x: r.x + r.w - 3.4, y: r.y + 3.4, corner: "top" } : { x: r.x + r.w - 3.4, y: r.y + r.h - 3.4, corner: "bottom" } };
  }

  // Aparatos sin marca manual dentro de su habitación: grilla con la mayor separación posible,
  // bajo el nombre y lejos del candado. Devuelve un punto por aparato, en orden.
  function autoLayout(r, n, chrome) {
    if (!n) return [];
    const lockBottom = chrome && chrome.lock && chrome.lock.corner === "bottom";
    const x0 = r.x + 3.2, x1 = r.x + r.w - 3.2;
    const y0 = r.y + 6.2, y1 = r.y + r.h - (lockBottom ? 6.4 : 3.6);
    const W = Math.max(0.5, x1 - x0), H = Math.max(0.5, y1 - y0);
    let best = null;
    for (let cols = 1; cols <= n; cols++) {
      const rows = Math.ceil(n / cols);
      // Separación real entre centros vecinos (se busca la mayor posible)
      const gap = Math.min(W / cols, H / rows);
      if (!best || gap > best.gap + 1e-9) best = { cols, rows, gap };
    }
    const { cols, rows } = best;
    const pts = [];
    for (let i = 0; i < n; i++) {
      const c = i % cols, row = Math.floor(i / cols);
      // La última fila incompleta queda centrada
      const inRow = row === rows - 1 ? n - cols * (rows - 1) : cols;
      const cx = x0 + (W * (c + 0.5 + (cols - inRow) / 2)) / cols;
      pts.push({ x: Math.round(cx * 10) / 10, y: Math.round((y0 + (H * (row + 0.5)) / rows) * 10) / 10 });
    }
    return pts;
  }

  // Dónde va la etiqueta de cada aparato, sin encimarse: debajo; si choca, arriba; si también
  // choca, oculta (se ve al enfocar, en edición o si no tiene conexión). Determinista: se recorre
  // de arriba abajo y de izquierda a derecha. items: { id, x, y, text, size? }
  const DOT = 2.7;
  function labelPlan(items, opts) {
    const o = opts || {};
    const below = o.below || 6.4, above = o.above || 4.1, h = o.height || 2;
    const boxes = (items || []).map((it) => ({ x0: it.x - DOT, x1: it.x + DOT, y0: it.y - DOT, y1: it.y + DOT }));
    const fixed = o.obstacles || []; // nombres de habitación y candados
    const hit = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
    const placed = [];
    const out = new Map();
    const order = (items || []).map((it, i) => i).sort((a, b) => (items[a].y - items[b].y) || (items[a].x - items[b].x) || String(items[a].id).localeCompare(String(items[b].id)));
    for (const i of order) {
      const it = items[i];
      if (!it.text) { out.set(it.id, "none"); continue; }
      const w = textWidth(it.text, it.size || 1.8) + 0.4;
      const boxAt = (dy) => ({ x0: it.x - w / 2, x1: it.x + w / 2, y0: it.y + dy - h * 0.8, y1: it.y + dy + h * 0.2 });
      const ok = (b) => !placed.some((p) => hit(b, p)) && !boxes.some((d, j) => j !== i && hit(b, d)) && !fixed.some((f) => hit(b, f));
      let where = "hidden";
      for (const [pos, dy] of [["below", below], ["above", -above]]) {
        const b = boxAt(dy);
        if (ok(b)) { where = pos; placed.push(b); break; }
      }
      out.set(it.id, where);
    }
    return out;
  }

  // Lo que ya está dibujado en cada habitación y una etiqueta no debe tapar: su nombre y su candado
  function roomObstacles(rooms) {
    const out = [];
    for (const r of rooms || []) {
      const y = r.y + 3.4;
      out.push({ x0: r.x + 1.4, x1: r.x + 1.8 + textWidth(r.name, NAME_SIZE), y0: y - NAME_SIZE * 0.8, y1: y + 0.4 });
      const l = roomChrome(r).lock;
      out.push({ x0: l.x - LOCK_R, x1: l.x + LOCK_R, y0: l.y - LOCK_R, y1: l.y + LOCK_R });
    }
    return out;
  }

  // Distancia mínima entre centros (para medir y para tests)
  function minDistance(points) {
    let d = Infinity;
    for (let i = 0; i < points.length; i++) for (let j = i + 1; j < points.length; j++) d = Math.min(d, Math.hypot(points[i].x - points[j].x, points[i].y - points[j].y));
    return d;
  }

  return { LAMP, PAD, viewBox, viewBoxAttr, textWidth, roomChrome, autoLayout, labelPlan, roomObstacles, minDistance };
});
