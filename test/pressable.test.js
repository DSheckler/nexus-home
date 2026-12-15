// «Mantener presionado» con un elemento y eventos simulados (sin navegador)
const { test } = require("node:test");
const assert = require("node:assert/strict");
const DS = require("../public/js/devstate.js");

function fakeEl() {
  const on = new Map();
  return {
    addEventListener: (t, f) => { if (!on.has(t)) on.set(t, []); on.get(t).push(f); },
    fire(type, props) {
      const e = { type, button: 0, pointerId: 1, clientX: 0, clientY: 0, stopped: false, prevented: false,
        stopPropagation() { this.stopped = true; }, preventDefault() { this.prevented = true; }, ...(props || {}) };
      for (const f of on.get(type) || []) f(e);
      return e;
    },
  };
}
function fakeTimers() {
  let t = 0, seq = 0; const live = new Map();
  return {
    setTimer: (f, ms) => { const id = ++seq; live.set(id, { at: t + ms, f }); return id; },
    clearTimer: (id) => live.delete(id),
    advance(ms) { t += ms; for (const [id, x] of [...live]) if (x.at <= t && live.has(id)) { live.delete(id); x.f(); } },
    count: () => live.size,
    now: () => t,
  };
}
function setup() {
  const el = fakeEl(), tm = fakeTimers(), log = [];
  const ctl = DS.pressable(el, { ms: 600, setTimer: tm.setTimer, clearTimer: tm.clearTimer, now: tm.now,
    onTap: () => log.push("tap"), onHold: () => log.push("hold"), onProgress: (v) => log.push(v ? "p+" : "p-") });
  // Toque completo: pointerdown, pointerup y click (como el navegador)
  const tap = (id = 1) => { el.fire("pointerdown", { pointerId: id }); el.fire("pointerup", { pointerId: id }); el.fire("click"); };
  return { el, tm, log, ctl, tap };
}

test("toque corto: solo onTap, sin temporizadores vivos", () => {
  const { tm, log, tap } = setup();
  tap();
  assert.deepEqual(log, ["p+", "p-", "tap"]);
  assert.equal(tm.count(), 0);
});

test("mantener ~600 ms: onHold una vez y el click de ese gesto no cuenta como toque", () => {
  const { el, tm, log } = setup();
  el.fire("pointerdown");
  tm.advance(599);
  assert.deepEqual(log, ["p+"], "aún no");
  tm.advance(1);
  assert.deepEqual(log, ["p+", "p-", "hold"]);
  el.fire("pointerup");
  const c = el.fire("click");
  assert.equal(c.prevented, true);
  assert.deepEqual(log, ["p+", "p-", "hold"], "el click del mismo gesto se ignora");
  assert.equal(tm.count(), 0);
});

test("mantener, soltar fuera (sin click) y luego tocar: el toque siguiente funciona", () => {
  const { el, tm, log, tap } = setup();
  el.fire("pointerdown");
  tm.advance(600);
  el.fire("pointerleave"); // el dedo sale y suelta afuera: no llega pointerup ni click al elemento
  tap();
  assert.deepEqual(log, ["p+", "p-", "hold", "p+", "p-", "tap"]);
});

test("cancelación: pointercancel o pointerleave limpian sin onHold ni temporizador vivo", () => {
  for (const kind of ["pointercancel", "pointerleave"]) {
    const { el, tm, log } = setup();
    el.fire("pointerdown");
    tm.advance(300);
    el.fire(kind);
    assert.equal(tm.count(), 0, kind + ": temporizador limpio");
    tm.advance(1000);
    assert.deepEqual(log, ["p+", "p-"], kind + ": sin hold");
  }
});

test("moverse más de 12 px cancela el mantener", () => {
  const { el, tm, log } = setup();
  el.fire("pointerdown", { clientX: 0, clientY: 0 });
  el.fire("pointermove", { clientX: 20, clientY: 0 });
  tm.advance(1000);
  assert.deepEqual(log, ["p+", "p-"]);
});

test("segundo puntero: se ignora mientras el primero mantiene", () => {
  const { el, tm, log } = setup();
  el.fire("pointerdown", { pointerId: 1 });
  tm.advance(300);
  el.fire("pointerdown", { pointerId: 2 });
  el.fire("pointerup", { pointerId: 2 });
  el.fire("pointercancel", { pointerId: 2 });
  el.fire("pointerleave", { pointerId: 2 });
  tm.advance(300);
  assert.deepEqual(log, ["p+", "p-", "hold"], "el primer dedo completa su mantener");
  assert.equal(tm.count(), 0);
});

test("teclado: L y Mayús+Enter desbloquean; Enter y Espacio tocan", () => {
  const { el, log } = setup();
  el.fire("keydown", { key: "l" });
  el.fire("keydown", { key: "Enter", shiftKey: true });
  el.fire("keydown", { key: "Enter" });
  el.fire("keydown", { key: " " });
  assert.deepEqual(log, ["hold", "hold", "tap", "tap"]);
});

test("desactivado (ubicando luces): no hace nada", () => {
  const el = fakeEl(), tm = fakeTimers(), log = [];
  DS.pressable(el, { setTimer: tm.setTimer, clearTimer: tm.clearTimer, enabled: () => false, onTap: () => log.push("tap"), onHold: () => log.push("hold") });
  el.fire("pointerdown"); tm.advance(1000); el.fire("click"); el.fire("keydown", { key: "l" });
  assert.deepEqual(log, []);
  assert.equal(tm.count(), 0);
});

test("multitáctil: segundo dedo toca y suelta mientras el primero mantiene → su click no es un toque", () => {
  const { el, tm, log } = setup();
  el.fire("pointerdown", { pointerId: 1 });
  tm.advance(200);
  el.fire("pointerdown", { pointerId: 2 });
  el.fire("pointerup", { pointerId: 2 });
  const c2 = el.fire("click", { pointerId: 2 });
  assert.equal(c2.prevented, true);
  assert.deepEqual(log, ["p+"], "sin toque y sin gesto nuevo");
  tm.advance(400);
  assert.deepEqual(log, ["p+", "p-", "hold"], "el primer dedo completa su mantener");
});

test("multitáctil: después del «mantener», con el primer dedo aún apoyado, otro dedo no inicia gesto ni toca", () => {
  const { el, tm, log } = setup();
  el.fire("pointerdown", { pointerId: 1 });
  tm.advance(600);
  el.fire("pointerdown", { pointerId: 2 });
  tm.advance(600);
  el.fire("pointerup", { pointerId: 2 });
  el.fire("click", { pointerId: 2 });
  assert.deepEqual(log, ["p+", "p-", "hold"], "ni progreso, ni segundo hold, ni toque");
  assert.equal(tm.count(), 0);
  // Se levanta el primer dedo: su click se ignora; el toque siguiente funciona
  el.fire("pointerup", { pointerId: 1 });
  el.fire("click", { pointerId: 1 });
  el.fire("pointerdown", { pointerId: 3 }); el.fire("pointerup", { pointerId: 3 }); el.fire("click", { pointerId: 3 });
  assert.deepEqual(log, ["p+", "p-", "hold", "p+", "p-", "tap"]);
});

test("soltar el primer dedo tras «mantener» sin click (p. ej. el elemento se redibujó): el toque siguiente no queda suprimido", () => {
  const { el, tm, log, tap } = setup();
  el.fire("pointerdown", { pointerId: 1 });
  tm.advance(600);
  el.fire("pointerup", { pointerId: 1 }); // no llega click
  tap(4);
  assert.deepEqual(log, ["p+", "p-", "hold", "p+", "p-", "tap"]);
});

test("multitáctil: pointercancel del primer dedo libera el elemento para un gesto nuevo", () => {
  const { el, tm, log, tap } = setup();
  el.fire("pointerdown", { pointerId: 1 });
  tm.advance(100);
  el.fire("pointercancel", { pointerId: 1 });
  tap(2);
  assert.deepEqual(log, ["p+", "p-", "p+", "p-", "tap"]);
  assert.equal(tm.count(), 0);
});

test("un gesto colgado (nunca llegó el final) se descarta tras 15 s", () => {
  const { el, tm, log, tap } = setup();
  el.fire("pointerdown", { pointerId: 1 });
  tm.advance(600); // hold, y nunca llega pointerup
  tm.advance(15000);
  tap(5);
  assert.deepEqual(log, ["p+", "p-", "hold", "p+", "p-", "tap"]);
});

// Tarjeta con controles propios (botón Prender/Apagar, sliders): el gesto es del control, no de la tarjeta
function cardSetup() {
  const el = fakeEl(), tm = fakeTimers(), log = [];
  const node = (tag, parent) => ({ tag, parent, closest(sel) {
    const tags = sel.split(",").map((x) => x.trim().replace(/\[.*\]$/, ""));
    for (let n = this; n; n = n.parent) if (tags.includes(n.tag)) return n;
    return null; } });
  const card = node("section", null);
  const button = node("button", card), slider = node("input", card), free = node("div", card), label = node("span", button);
  DS.pressable(el, { ms: 600, setTimer: tm.setTimer, clearTimer: tm.clearTimer, now: tm.now,
    ignore: (e) => DS.fromControl(e, card), onTap: () => log.push("tap"), onHold: () => log.push("hold") });
  return { el, tm, log, card, button, slider, free, label };
}

test("tarjeta: mantener el botón Prender/Apagar no desbloquea ni hace doble acción", () => {
  const { el, tm, log, label } = cardSetup();
  const down = el.fire("pointerdown", { target: label });
  tm.advance(900);
  el.fire("pointerup", { target: label });
  const click = el.fire("click", { target: label });
  assert.deepEqual(log, [], "ni hold ni toque de la tarjeta");
  assert.equal(tm.count(), 0);
  assert.equal(click.prevented, false, "el click llega al botón y hace su orden");
  assert.equal(down.stopped, false);
});

test("tarjeta: arrastrar o mantener un slider no desbloquea; el teclado del slider tampoco", () => {
  const { el, tm, log, slider } = cardSetup();
  el.fire("pointerdown", { target: slider });
  tm.advance(1200);
  el.fire("pointerup", { target: slider });
  const k = el.fire("keydown", { target: slider, key: "l" });
  const sp = el.fire("keydown", { target: slider, key: " " });
  assert.deepEqual(log, []);
  assert.equal(k.prevented || sp.prevented, false, "las teclas siguen siendo del slider");
});

test("tarjeta: mantener una zona libre sí desbloquea (y su click no cuenta como toque)", () => {
  const { el, tm, log, free, card } = cardSetup();
  el.fire("pointerdown", { target: free });
  tm.advance(600);
  el.fire("pointerup", { target: free });
  el.fire("click", { target: free });
  assert.deepEqual(log, ["hold"]);
  el.fire("pointerdown", { target: card }); el.fire("pointerup", { target: card }); el.fire("click", { target: card });
  assert.deepEqual(log, ["hold", "tap"], "toque en la tarjeta misma");
});

test("fromControl: sin target o el propio elemento no es control", () => {
  assert.equal(DS.fromControl({}, null), false);
  const root = { closest: () => root };
  assert.equal(DS.fromControl({ target: root }, root), false);
});
