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
  // Conservador: Figtree normal ≈ 0,55 em por letra; «Sin conexión» va en seminegrita (≈ 0,6 em)
  const textWidth = (s, size, bold) => String(s || "").length * size * (bold ? 0.62 : 0.58);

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

  // Dónde van el nombre y el texto de estado («Sin conexión», «Comprobando…») de cada aparato.
  // No basta con no encimarse: cada texto deja un respiro (BREATH) con otros textos, figuras de
  // otras luces (halo, anillo rojo, insignia), nombres y candados de habitación y bordes.
  // - Nombre y estado van como bloque, del mismo lado del punto: nombre y debajo el estado.
  // - En una habitación densa, el estado gana: «Sin conexión» se ve siempre, y el nombre (corto,
  //   numérico) se oculta hasta enfocar o ubicar.
  // - Un nombre largo puede partirse en dos líneas o correrse hacia adentro de su habitación.
  // Determinista: de arriba abajo y de izquierda a derecha.
  // items: { id, x, y, text, size?, state?, stateSize?, area?: { x0, y0, x1, y1 } }
  // opts: { obstacles, bounds: { x, y, w, h } }
  // Devuelve Map id → { pos: below|above|hidden|none, dx, dy, lines: [..], state: { dx, dy } | null }
  const NAME = 2.0, STATE = 1.7;  // tamaños de letra (iguales al CSS: .lamp-name / .lamp-state)
  const VIS = 3.2;                 // lo visible de un aparato alrededor de su centro (halo e insignia)
  const BREATH = 0.8;              // respiro mínimo entre textos y con lo demás (≈ 6 px en la tablet)
  const OWN = 0.6;                 // separación del texto con su propio aparato (cerca, sin tocarlo)
  const EDGE = 0.9;                // respiro con el borde de la habitación
  const LH = 1.15;                 // alto de línea, en tamaños de letra
  // Tocarse justo en el borde no es chocar (tolerancia para errores de redondeo)
  const E = 1e-6;
  const hitBox = (a, b) => a.x0 < b.x1 - E && b.x0 < a.x1 - E && a.y0 < b.y1 - E && b.y0 < a.y1 - E;
  const grow = (b, m) => ({ x0: b.x0 - m, x1: b.x1 + m, y0: b.y0 - m, y1: b.y1 + m });
  // Caja de un texto (una o más líneas) centrado en x, con la primera línea base en y
  function textBox(x, y, text, size, bold) {
    const sz = size || NAME, lines = Array.isArray(text) ? text : [text];
    const w = Math.max(...lines.map((l) => textWidth(l, sz, bold))) + 0.3;
    return { x0: x - w / 2, x1: x + w / 2, y0: y - sz * 0.85, y1: y + (lines.length - 1) * sz * LH + sz * 0.25 };
  }
  // Un nombre largo en dos líneas parejas («Lámpara y» / «estante»); null si no conviene
  function splitName(text) {
    const words = String(text || "").trim().split(/\s+/);
    if (words.length < 2) return null;
    let best = null;
    for (let k = 1; k < words.length; k++) {
      const a = words.slice(0, k).join(" "), b = words.slice(k).join(" ");
      const w = Math.max(a.length, b.length);
      if (!best || w < best.w) best = { w, lines: [a, b] };
    }
    return best.lines;
  }
  const overlap = (a, b) => Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
  function labelLayout(items, opts) {
    const o = opts || {};
    const list = items || [];
    const lamps = list.map((it) => ({ x0: it.x - VIS, x1: it.x + VIS, y0: it.y - VIS, y1: it.y + VIS }));
    const fixed = (o.obstacles || []).map((b) => grow(b, BREATH));
    const vb = o.bounds ? { x0: o.bounds.x, y0: o.bounds.y, x1: o.bounds.x + o.bounds.w, y1: o.bounds.y + o.bounds.h } : null;
    const placed = []; // cajas ya puestas, con su respiro
    const out = new Map();
    // Primero los aparatos con estado («Sin conexión» tiene prioridad), luego el resto
    const sorted = list.map((_, i) => i).sort((a, b) => (list[a].y - list[b].y) || (list[a].x - list[b].x) || String(list[a].id).localeCompare(String(list[b].id)));
    const order = sorted.filter((i) => list[i].state).concat(sorted.filter((i) => !list[i].state));
    for (const i of order) {
      const it = list[i], nSz = it.size || NAME, sSz = it.stateSize || STATE;
      let lim = it.area || vb;
      if (lim && vb && it.area) lim = { x0: Math.max(lim.x0, vb.x0), y0: Math.max(lim.y0, vb.y0), x1: Math.min(lim.x1, vb.x1), y1: Math.min(lim.y1, vb.y1) };
      const inside = (b) => !lim || (b.x0 >= lim.x0 + EDGE - 1e-9 && b.x1 <= lim.x1 - EDGE + 1e-9 && b.y0 >= lim.y0 + EDGE - 1e-9 && b.y1 <= lim.y1 - EDGE + 1e-9);
      const own = { x0: it.x - VIS - OWN, x1: it.x + VIS + OWN, y0: it.y - VIS - OWN, y1: it.y + VIS + OWN };
      const free = (b) => inside(b) && !hitBox(b, own) && !placed.some((p) => hitBox(b, p)) && !lamps.some((d, j) => j !== i && hitBox(b, grow(d, BREATH))) && !fixed.some((f) => hitBox(b, f));
      // Corre un grupo de cajas a lo ancho (mismo dx para todas) para que quepan en su habitación
      const shift = (boxes) => {
        if (!lim) return 0;
        const x0 = Math.min(...boxes.map((b) => b.x0)), x1 = Math.max(...boxes.map((b) => b.x1));
        let dx = 0;
        if (x1 > lim.x1 - EDGE) dx = lim.x1 - EDGE - x1;
        if (x0 + dx < lim.x0 + EDGE) dx = lim.x0 + EDGE - x0;
        return dx;
      };
      const mv = (b, dx) => ({ x0: b.x0 + dx, x1: b.x1 + dx, y0: b.y0, y1: b.y1 });
      const name = it.text ? String(it.text) : "", state = it.state ? String(it.state) : "";
      const variants = name ? [[name]].concat(splitName(name) && textWidth(name, nSz) > 9 ? [splitName(name)] : []) : [];
      // Posiciones de un bloque: nombre (n líneas) y opcionalmente el estado debajo de él
      const nameH = (lines) => (lines.length - 1) * nSz * LH;
      const belowY = VIS + OWN + nSz * 0.85;                 // línea base del nombre bajo el punto
      const stBelowAlone = VIS + OWN + sSz * 0.85;           // estado solo, bajo el punto
      const stAboveAlone = -(VIS + OWN + sSz * 0.25);        // estado solo, sobre el punto
      const stH = (sl) => (sl.length - 1) * sSz * LH;
      const tryBlock = (lines, side, sl) => {
        let ny, sy = null;
        if (side === "below") { ny = belowY; if (state) sy = ny + nameH(lines) + nSz * 0.25 + 0.3 + sSz * 0.85; }
        else {
          if (state) { sy = stAboveAlone - stH(sl); ny = sy - sSz * 0.85 - 0.3 - nSz * 0.25 - nameH(lines); }
          else ny = -(VIS + OWN + nSz * 0.25) - nameH(lines);
        }
        const nb = textBox(it.x, it.y + ny, lines, nSz);
        const sb = state ? textBox(it.x, it.y + sy, sl, sSz, true) : null;
        const dx = shift(sb ? [nb, sb] : [nb]);
        const n2 = mv(nb, dx), s2 = sb && mv(sb, dx);
        if (!free(n2) || (s2 && (!free(s2) || hitBox(n2, s2)))) return null;
        return { pos: side, dx, dy: ny, lines, state: s2 ? { dx, dy: sy, lines: sl, box: s2 } : null, boxes: s2 ? [n2, s2] : [n2] };
      };
      const tryState = (dy, sx, sl) => {
        const sb = textBox(it.x + (sx || 0), it.y + dy, sl, sSz, true);
        const dx = (sx || 0) + shift([sb]);
        const b = mv(sb, dx - (sx || 0));
        return free(b) ? { dx, dy, lines: sl, box: b } : null;
      };
      const stLines = state ? [[state]].concat(splitName(state) ? [splitName(state)] : []) : [];
      let res = null;
      // 1) Bloque completo (nombre en una o dos líneas + estado), debajo y si no arriba
      for (const side of ["below", "above"]) {
        for (const sl of state ? stLines : [null]) {
          for (const lines of variants) { res = tryBlock(lines, side, sl); if (res) break; }
          if (res) break;
        }
        if (res) break;
      }
      // 2) Con estado y sin lugar para el bloque: solo el estado, pegado a su punto
      if (!res && state) {
        // Pegado a su punto: debajo o arriba (en una o dos líneas), corrido a un lado, y al final al costado
        const spots = [];
        for (const sl of stLines) {
          const sW = Math.max(...sl.map((l) => textWidth(l, sSz, true))) / 2 + 0.2;
          spots.push([stBelowAlone, 0, sl], [stAboveAlone - stH(sl), 0, sl]);
        }
        for (const sl of stLines) {
          const sW = Math.max(...sl.map((l) => textWidth(l, sSz, true))) / 2 + 0.2;
          spots.push([stBelowAlone, sW * 0.6, sl], [stBelowAlone, -sW * 0.6, sl], [stAboveAlone - stH(sl), sW * 0.6, sl], [stAboveAlone - stH(sl), -sW * 0.6, sl]);
        }
        for (const sl of stLines.slice().reverse()) {
          const sW = Math.max(...sl.map((l) => textWidth(l, sSz, true))) / 2 + 0.2;
          spots.push([0.55 * sSz - stH(sl) / 2, VIS + OWN + sW, sl], [0.55 * sSz - stH(sl) / 2, -(VIS + OWN + sW), sl]);
        }
        for (const [dy, sx, sl] of spots) { const st = tryState(dy, sx, sl); if (st) { res = { pos: name ? "hidden" : "none", dx: 0, dy: belowY, lines: variants[0] || [], state: st, boxes: [st.box] }; break; } }
        if (!res) {
          // Nada libre: igual se ve, donde menos choca
          let best = null;
          for (const [dy, sx, sl] of spots) {
            const sb = textBox(it.x + sx, it.y + dy, sl, sSz, true), dx = sx + shift([sb]), b = mv(sb, dx - sx);
            // Encima de otro texto pesa mucho más que rozar una figura
            const cost = placed.reduce((a, c) => a + 10 * overlap(b, c), 0) + [...fixed, ...lamps.filter((_, j) => j !== i).map((d) => grow(d, BREATH)), own].reduce((a, c) => a + overlap(b, c), 0) + (inside(b) ? 0 : 50);
            if (!best || cost < best.cost - 1e-9) best = { cost, st: { dx, dy, lines: sl, box: b } };
          }
          res = { pos: name ? "hidden" : "none", dx: 0, dy: belowY, lines: variants[0] || [], state: best.st, boxes: [best.st.box] };
        }
      }
      if (!res) res = { pos: name ? "hidden" : "none", dx: 0, dy: belowY, lines: variants[0] || [], state: null, boxes: [] };
      for (const b of res.boxes) placed.push(grow(b, BREATH));
      out.set(it.id, { pos: res.pos, dx: Math.round(res.dx * 100) / 100, dy: Math.round(res.dy * 100) / 100, lines: res.lines,
        state: res.state ? { dx: Math.round(res.state.dx * 100) / 100, dy: Math.round(res.state.dy * 100) / 100, lines: res.state.lines } : null });
    }
    return out;
  }
  // Nombre para mostrar en el plano (no cambia el guardado): a un enchufe no se le repite
  // «Enchufe», porque el color y la forma ya lo dicen («Enchufe de la lámpara» → «Lámpara»)
  function plainName(name, isPlug) {
    let n = String(name || "").trim();
    if (isPlug) {
      const m = n.match(/^enchufe(?:\s+(?:de\s+la|del|de|la|el))?\s+(.+)$/i);
      if (m) n = m[1].charAt(0).toUpperCase() + m[1].slice(1);
    }
    return n;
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

  // Distribución para mirar (no cambia lo guardado): separa las habitaciones con un pasillo y, si la
  // pantalla es ancha y el plano alto (p. ej. en L), pone las filas de habitaciones una al lado de la
  // otra para que se vean más grandes. Cada habitación solo se traslada (misma escala y forma) y sus
  // aparatos se mueven con ella. Al ubicar luces se usa el plano real (sin esto).
  // aspect = ancho/alto del escenario. Devuelve { plan, point(p), moved, sideBySide, gain }.
  const ROOM_GAP = 2.4;
  function arrange(plan, aspect, opts) {
    const o = opts || {}, gap = o.gap != null ? o.gap : ROOM_GAP, tol = 0.6;
    const rooms = ((plan && plan.rooms) || []).filter((r) => [r.x, r.y, r.w, r.h].every((v) => Number.isFinite(Number(v))) && r.w > 0 && r.h > 0);
    const identity = { plan, point: (p) => p, moved: false, sideBySide: false, gain: 1 };
    if (rooms.length < 2) return identity;
    const ov = (a0, a1, b0, b1) => Math.min(a1, b1) - Math.max(a0, b0) > tol;
    // Cuántas habitaciones hay en cadena a la izquierda / arriba de cada una (para meter pasillos)
    const depth = (set, axis) => {
      const memo = new Map();
      const d = (r) => {
        if (memo.has(r)) return memo.get(r);
        memo.set(r, 0);
        let best = 0;
        for (const q of set) {
          if (q === r) continue;
          const before = axis === "x" ? q.x + q.w <= r.x + tol && ov(q.y, q.y + q.h, r.y, r.y + r.h) : q.y + q.h <= r.y + tol && ov(q.x, q.x + q.w, r.x, r.x + r.w);
          if (before) best = Math.max(best, d(q) + 1);
        }
        memo.set(r, best);
        return best;
      };
      return new Map(set.map((r) => [r, d(r)]));
    };
    const spread = (set) => {
      const dx = depth(set, "x"), dy = depth(set, "y");
      return new Map(set.map((r) => [r, { dx: dx.get(r) * gap, dy: dy.get(r) * gap }]));
    };
    const bbox = (list, off) => {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const r of list) { const t = off.get(r); x0 = Math.min(x0, r.x + t.dx); y0 = Math.min(y0, r.y + t.dy); x1 = Math.max(x1, r.x + r.w + t.dx); y1 = Math.max(y1, r.y + r.h + t.dy); }
      return { x0, y0, x1, y1, w: x1 - x0, h: y1 - y0 };
    };
    const score = (b) => Math.min(aspect / b.w, 1 / b.h); // tamaño relativo en un escenario de ese ancho/alto
    // A) Forma real, con pasillos
    const offA = spread(rooms), bA = bbox(rooms, offA);
    // B) Filas (habitaciones que comparten alto) una al lado de la otra, alineadas arriba
    const bands = [];
    for (const r of rooms.slice().sort((a, b) => a.y - b.y || a.x - b.x)) {
      const band = bands.find((bd) => bd.some((q) => ov(q.y, q.y + q.h, r.y, r.y + r.h)));
      if (band) band.push(r); else bands.push([r]);
    }
    // Unir filas que quedaron encadenadas (una habitación alta puede tocar dos filas)
    for (let i = 0; i < bands.length; i++) for (let j = i + 1; j < bands.length; j++) {
      if (bands[i].some((a) => bands[j].some((b) => ov(a.y, a.y + a.h, b.y, b.y + b.h)))) { bands[i].push(...bands[j]); bands.splice(j, 1); j = i; }
    }
    let offB = null, bB = null;
    if (bands.length > 1 && Number.isFinite(aspect) && aspect > 0) {
      offB = new Map();
      const top = Math.min(...rooms.map((r) => r.y));
      let cursor = Math.min(...rooms.map((r) => r.x));
      for (const band of bands) {
        const inner = spread(band), b = bbox(band, inner);
        for (const r of band) { const t = inner.get(r); offB.set(r, { dx: t.dx + cursor - b.x0, dy: t.dy + top - b.y0 }); }
        cursor += b.w + gap * 1.5;
      }
      bB = bbox(rooms, offB);
    }
    const useB = o.rows !== false && offB && score(bB) > score(bA) * (o.minGain || 1.12);
    const off = useB ? offB : offA, bx = useB ? bB : bA;
    const gain = useB ? score(bB) / score(bA) : 1;
    const r2 = (v) => Math.round(v * 100) / 100;
    const shown = (plan.rooms || []).map((r) => { const t = off.get(r); return t ? { ...r, x: r2(r.x + t.dx), y: r2(r.y + t.dy) } : r; });
    // Un punto se mueve con la habitación que lo contiene (o la más cercana)
    const point = (p) => {
      if (!p) return p;
      let best = null, bd = Infinity;
      for (const r of rooms) {
        const dx = Math.max(r.x - p.x, 0, p.x - (r.x + r.w)), dy = Math.max(r.y - p.y, 0, p.y - (r.y + r.h)), d = Math.hypot(dx, dy);
        if (d < bd - 1e-9) { bd = d; best = r; }
      }
      const t = best ? off.get(best) : { dx: 0, dy: 0 };
      return { ...p, x: Math.round((p.x + t.dx) * 100) / 100, y: Math.round((p.y + t.dy) * 100) / 100 };
    };
    return { plan: { ...plan, rooms: shown, width: Math.max(plan.width || 0, bx.x1), height: Math.max(plan.height || 0, bx.y1) }, point, moved: true, sideBySide: !!useB, gain };
  }

  // Para mirar: solo las habitaciones que tienen algún aparato (un recibidor o baño sin nada solo
  // ocupa espacio). points = posiciones de los aparatos. Si ninguna tiene, se dejan todas. Lo
  // guardado no cambia; al ubicar luces se ven todas para poder poner una luz en cualquiera.
  function withDevices(plan, points) {
    const rooms = (plan && plan.rooms) || [], pts = (points || []).filter((q) => q && Number.isFinite(q.x) && Number.isFinite(q.y));
    const used = rooms.filter((r) => pts.some((q) => q.x >= r.x - E && q.x <= r.x + r.w + E && q.y >= r.y - E && q.y <= r.y + r.h + E));
    if (!used.length || used.length === rooms.length) return plan;
    return { ...plan, rooms: used };
  }

  // Cuadrícula pareja (1.41.6): para mirar, cada habitación con aparatos ocupa una baldosa igual y
  // juntas llenan el espacio disponible (aspect = ancho/alto de ese espacio). Se mantiene el orden de
  // lectura de la casa (de arriba abajo, de izquierda a derecha). Cada aparato conserva su posición
  // relativa dentro de su habitación. Lo guardado no cambia.
  // Devuelve { plan, point(p), cols, rows } o null si no hay habitaciones.
  function grid(plan, aspect, opts) {
    const o = opts || {}, H = o.height || 72, gap = o.gap != null ? o.gap : ROOM_GAP;
    const rooms = ((plan && plan.rooms) || []).filter((r) => [r.x, r.y, r.w, r.h].every((v) => Number.isFinite(Number(v))) && r.w > 0 && r.h > 0);
    if (!rooms.length) return null;
    const a = Number.isFinite(aspect) && aspect > 0.3 ? Math.min(aspect, 6) : 1.5, W = Math.round(H * a * 10) / 10;
    const n = rooms.length;
    let cols = 1, best = -1;
    for (let c = 1; c <= n; c++) {
      const rws = Math.ceil(n / c), tw = (W - gap * (c + 1)) / c, th = (H - gap * (rws + 1)) / rws;
      const empty = c * rws - n, sc = Math.min(tw, th * 1.25) - empty * 2; // baldosas anchas leen mejor
      if (sc > best + 1e-9) { best = sc; cols = c; }
    }
    const rws = Math.ceil(n / cols), tw = (W - gap * (cols + 1)) / cols, th = (H - gap * (rws + 1)) / rws;
    // Orden de lectura: por filas reales (las que comparten alto), luego de izquierda a derecha
    const order = rooms.slice().sort((p, q) => {
      const sameRow = Math.min(p.y + p.h, q.y + q.h) - Math.max(p.y, q.y) > Math.min(p.h, q.h) * 0.5;
      return sameRow ? p.x - q.x || p.y - q.y : p.y - q.y || p.x - q.x;
    });
    const r2 = (v) => Math.round(v * 100) / 100;
    const tile = new Map();
    order.forEach((r, i) => {
      const row = Math.floor(i / cols), inRow = row === rws - 1 ? n - row * cols : cols;
      const col = i - row * cols, lead = (W - inRow * tw - (inRow - 1) * gap) / 2; // última fila centrada
      tile.set(r, { ...r, x: r2(lead + col * (tw + gap)), y: r2(gap + row * (th + gap)), w: r2(tw), h: r2(th) });
    });
    // Interior útil de una baldosa: deja lugar al nombre y al candado arriba y a los bordes
    const inner = (t) => ({ x0: t.x + 4, x1: t.x + t.w - 4, y0: t.y + 7, y1: t.y + t.h - 4 });
    const clamp01 = (v) => Math.min(1, Math.max(0, v));
    const point = (p) => {
      if (!p) return p;
      let src = null, bd = Infinity;
      for (const r of rooms) {
        const dx = Math.max(r.x - p.x, 0, p.x - (r.x + r.w)), dy = Math.max(r.y - p.y, 0, p.y - (r.y + r.h)), d = Math.hypot(dx, dy);
        if (d < bd - 1e-9) { bd = d; src = r; }
      }
      const t = tile.get(src), i = inner(t);
      const fx = clamp01((p.x - src.x) / src.w), fy = clamp01((p.y - src.y) / src.h);
      return { ...p, x: r2(i.x0 + fx * (i.x1 - i.x0)), y: r2(i.y0 + fy * (i.y1 - i.y0)) };
    };
    // Inversa (para ubicar luces sobre las baldosas): un punto de baldosa → el punto del plano real
    // dentro de esa habitación (a ≥ 0,5 de sus bordes). Soltar en el pasillo o fuera de las baldosas
    // devuelve null (no se cambia nada). Devuelve { x, y, room } con room = la habitación guardada.
    const IN = 0.5;
    const unpoint = (q) => {
      if (!q || !Number.isFinite(q.x) || !Number.isFinite(q.y)) return null;
      for (const src of rooms) {
        const t = tile.get(src);
        if (q.x < t.x || q.x > t.x + t.w || q.y < t.y || q.y > t.y + t.h) continue;
        const i = inner(t), fx = clamp01((q.x - i.x0) / (i.x1 - i.x0)), fy = clamp01((q.y - i.y0) / (i.y1 - i.y0));
        const m = Math.min(IN, src.w / 4), n = Math.min(IN, src.h / 4);
        const x = Math.min(src.x + src.w - m, Math.max(src.x + m, src.x + fx * src.w));
        const y = Math.min(src.y + src.h - n, Math.max(src.y + n, src.y + fy * src.h));
        return { x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10, room: src };
      }
      return null;
    };
    return { plan: { ...plan, width: W, height: H, rooms: (plan.rooms || []).filter((r) => tile.has(r)).map((r) => tile.get(r)) }, point, unpoint, cols, rows: rws };
  }

  // Resumen al lado del plano: solo si el plano (alto, o en forma de L) deja una franja lateral
  // libre de al menos minW sin achicar el dibujo. stage = { w, h } en px; vb = viewBox.
  // Devuelve { show, width, drawnW } (px). El dibujo conserva su tamaño: escala = alto / vb.h.
  function sidePanel(stage, vb, opts) {
    const o = opts || {}, minW = o.minW || 220, maxW = o.maxW || 320, gap = o.gap || 16;
    const W = Math.max(0, stage && stage.w || 0), H = Math.max(0, stage && stage.h || 0);
    if (!W || !H || !vb || !(vb.w > 0) || !(vb.h > 0)) return { show: false, width: 0, drawnW: W };
    const scale = Math.min(W / vb.w, H / vb.h), drawnW = vb.w * scale;
    const free = W - drawnW;
    if (free < minW + gap) return { show: false, width: 0, drawnW };
    return { show: true, width: Math.round(Math.min(maxW, free - gap)), drawnW: Math.round(drawnW) };
  }

  // Distancia mínima entre centros (para medir y para tests)
  function minDistance(points) {
    let d = Infinity;
    for (let i = 0; i < points.length; i++) for (let j = i + 1; j < points.length; j++) d = Math.min(d, Math.hypot(points[i].x - points[j].x, points[i].y - points[j].y));
    return d;
  }

  return { LAMP, PAD, NAME, STATE, VIS, BREATH, EDGE, viewBox, viewBoxAttr, textWidth, textBox, splitName, plainName, roomChrome, autoLayout, labelLayout, labelPlan, roomArea, roomObstacles, sidePanel, arrange, withDevices, grid, ROOM_GAP, minDistance };
});
