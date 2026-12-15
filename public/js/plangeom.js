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

  // Dónde van el nombre y el texto de estado («Sin conexión», «Comprobando…») de cada aparato,
  // sin encimarse con otros puntos, otras etiquetas, nombres de habitación, candados ni bordes.
  // - El estado nunca se oculta: debajo, arriba o al lado del punto; si nada está libre, en el
  //   lugar con menos choque.
  // - El nombre va debajo; si choca, arriba; puede correrse a un lado para no salirse de su
  //   habitación; si no cabe en ninguna parte, oculto (se ve al enfocar y al ubicar).
  // Determinista: de arriba abajo y de izquierda a derecha.
  // items: { id, x, y, text, size?, state?, stateSize?, area?: { x0, y0, x1, y1 } }
  // opts: { obstacles, bounds: { x, y, w, h }, below, above }
  // Devuelve Map id → { pos: below|above|hidden|none, dx, dy, state: { dx, dy } | null }
  const DOT = 2.7, NAME = 1.8, STATE = 1.5, EDGE = 0.4;
  const hitBox = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
  // Caja de un texto centrado en (x, y = línea base)
  function textBox(x, y, text, size) {
    const sz = size || NAME, w = textWidth(text, sz) + 0.4;
    return { x0: x - w / 2, x1: x + w / 2, y0: y - sz * 0.85, y1: y + sz * 0.25 };
  }
  const overlap = (a, b) => Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
  function labelLayout(items, opts) {
    const o = opts || {};
    const below = o.below || 6.4, above = o.above || 4.1;
    const list = items || [];
    const dots = list.map((it) => ({ x0: it.x - DOT, x1: it.x + DOT, y0: it.y - DOT, y1: it.y + DOT }));
    const fixed = o.obstacles || [];
    const vb = o.bounds ? { x0: o.bounds.x, y0: o.bounds.y, x1: o.bounds.x + o.bounds.w, y1: o.bounds.y + o.bounds.h } : null;
    const placed = [];
    const out = new Map();
    const order = list.map((_, i) => i).sort((a, b) => (list[a].y - list[b].y) || (list[a].x - list[b].x) || String(list[a].id).localeCompare(String(list[b].id)));
    for (const i of order) {
      const it = list[i];
      // Límite de cada texto: su habitación (si se sabe) dentro de lo dibujado
      let lim = it.area || vb;
      if (lim && vb && it.area) lim = { x0: Math.max(lim.x0, vb.x0), y0: Math.max(lim.y0, vb.y0), x1: Math.min(lim.x1, vb.x1), y1: Math.min(lim.y1, vb.y1) };
      // Corre el texto a un lado para que no se salga del límite (solo horizontal)
      const fit = (dx, dy, text, size) => {
        let b = textBox(it.x + dx, it.y + dy, text, size);
        if (lim) {
          if (b.x1 > lim.x1 - EDGE) dx -= b.x1 - (lim.x1 - EDGE);
          b = textBox(it.x + dx, it.y + dy, text, size);
          if (b.x0 < lim.x0 + EDGE) dx += lim.x0 + EDGE - b.x0;
          b = textBox(it.x + dx, it.y + dy, text, size);
        }
        return { dx: Math.round(dx * 100) / 100, dy, box: b };
      };
      const inside = (b) => !lim || (b.x0 >= lim.x0 + EDGE - 1e-9 && b.x1 <= lim.x1 - EDGE + 1e-9 && b.y0 >= lim.y0 + EDGE - 1e-9 && b.y1 <= lim.y1 - EDGE + 1e-9);
      // Ningún punto, ni siquiera el propio (al correr un texto hacia adentro puede caerle encima)
      const free = (b, extra) => inside(b) && !placed.some((p) => hitBox(b, p)) && !dots.some((d) => hitBox(b, d)) && !fixed.some((f) => hitBox(b, f)) && !(extra || []).some((e) => hitBox(b, e));
      const name = it.text ? String(it.text) : "", state = it.state ? String(it.state) : "";
      const sW = textWidth(state, STATE) / 2 + 0.2;
      let res = null;
      if (state) {
        // Combinaciones nombre + estado, en orden de preferencia
        const combos = [
          ["below", below, below + 2.2], ["above", -above, below], ["above", -above - 2.1, -above],
          ["hidden", null, below], ["hidden", null, -above], ["hidden", null, 0.5, 3.9 + sW], ["hidden", null, 0.5, -3.9 - sW],
          // Debajo o arriba, corrido a un lado (sigue pegado a su punto)
          ["hidden", null, below, sW], ["hidden", null, below, -sW], ["hidden", null, -above, sW], ["hidden", null, -above, -sW],
        ];
        for (const [pos, ny, sy, sx] of combos) {
          if (pos !== "hidden" && !name) continue;
          const st = fit(sx || 0, sy, state, STATE);
          if (!free(st.box)) continue;
          if (pos === "hidden") { res = { pos: name ? "hidden" : "none", dx: 0, dy: below, state: st }; break; }
          const nm = fit(0, ny, name, NAME);
          if (!free(nm.box, [st.box])) continue;
          res = { pos, dx: nm.dx, dy: ny, state: st, nameBox: nm.box };
          break;
        }
        if (!res) {
          // Nada libre: el estado igual se ve, donde menos choca
          let best = null;
          for (const [sy, sx] of [[below, 0], [-above, 0], [0.5, 3.9 + sW], [0.5, -3.9 - sW]]) {
            const st = fit(sx, sy, state, STATE);
            const cost = [...placed, ...fixed, ...dots].reduce((a, b) => a + overlap(st.box, b), 0);
            if (!best || cost < best.cost - 1e-9) best = { cost, st };
          }
          res = { pos: name ? "hidden" : "none", dx: 0, dy: below, state: best.st };
        }
      } else if (name) {
        for (const [pos, ny] of [["below", below], ["above", -above]]) {
          const nm = fit(0, ny, name, NAME);
          if (free(nm.box)) { res = { pos, dx: nm.dx, dy: ny, state: null, nameBox: nm.box }; break; }
        }
        if (!res) res = { pos: "hidden", dx: 0, dy: below, state: null };
      } else res = { pos: "none", dx: 0, dy: below, state: null };
      if (res.nameBox) placed.push(res.nameBox);
      if (res.state) placed.push(res.state.box);
      out.set(it.id, { pos: res.pos, dx: res.dx, dy: res.dy, state: res.state ? { dx: res.state.dx, dy: res.state.dy } : null });
    }
    return out;
  }
  // Versión corta (solo dónde va el nombre): Map id → below|above|hidden|none
  function labelPlan(items, opts) {
    const out = new Map();
    for (const [id, v] of labelLayout(items, opts)) out.set(id, v.pos);
    return out;
  }
  // Rectángulo de una habitación, para limitar las etiquetas de sus aparatos
  const roomArea = (r) => (r ? { x0: r.x, y0: r.y, x1: r.x + r.w, y1: r.y + r.h } : undefined);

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

  return { LAMP, PAD, NAME, STATE, viewBox, viewBoxAttr, textWidth, textBox, roomChrome, autoLayout, labelLayout, labelPlan, roomArea, roomObstacles, minDistance };
});
