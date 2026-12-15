// NEXUS Home - estado de luces y enchufes, compartido entre el plano y la lista.
// Lógica pura (sin pantalla) + un ayudante de «mantener presionado». Funciona en el navegador
// (window.NexusDevState) y en Node para los tests (module.exports).
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.NexusDevState = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  // ---------- estado de un aparato ----------
  // power: lo que sabemos de la luz (on | off | unknown).
  // connectivity: si el aparato contesta (online | checking | offline | unknown).
  // Si no contesta no sabemos si está prendido: power pasa a unknown (lastPower guarda el último conocido).
  const FAILS_TO_OFFLINE = 2;

  function connectivityOf(d) {
    if (!d) return "unknown";
    if (["online", "checking", "offline", "unknown"].includes(d.connectivity)) return d.connectivity;
    // Formato anterior: off (tablet) u online (nube / /api/devices)
    if (d.off === true || d.online === false) return "offline";
    if (d.off === false || d.online === true) return "online";
    return "unknown";
  }

  function normalize(d) {
    const connectivity = connectivityOf(d);
    const lastPower = typeof (d && d.on) === "boolean" ? (d.on ? "on" : "off") : "unknown";
    return {
      power: connectivity === "offline" ? "unknown" : lastPower,
      lastPower,
      connectivity,
      lastSeenAt: d && Number(d.lastSeenAt) > 0 ? Number(d.lastSeenAt) : null,
    };
  }

  // Transición tras una consulta: ok=true si contestó. Una sola falla pasa por «checking»;
  // recién con FAILS_TO_OFFLINE fallas seguidas queda «offline». Una respuesta vuelve a «online».
  function nextConnectivity(prev, ok, now) {
    const p = prev || {};
    if (ok) return { connectivity: "online", fails: 0, lastSeenAt: now };
    const fails = (Number(p.fails) || 0) + 1;
    return { connectivity: fails >= FAILS_TO_OFFLINE ? "offline" : "checking", fails, lastSeenAt: p.lastSeenAt || null };
  }

  // Aplica la transición sobre un aparato y mantiene el campo antiguo «off» para el servidor y el celular
  function markSeen(d, ok, now) {
    const n = nextConnectivity({ fails: d.fails, lastSeenAt: d.lastSeenAt }, ok, now == null ? Date.now() : now);
    d.connectivity = n.connectivity; d.fails = n.fails;
    if (n.lastSeenAt) d.lastSeenAt = n.lastSeenAt;
    d.off = n.connectivity === "offline";
    return d;
  }

  // Texto y clase para mostrar. Nunca dice «interruptor apagado»: solo que no responde.
  function view(d) {
    const s = normalize(d);
    const plug = d && d.kind === "plug";
    let text;
    if (s.connectivity === "offline") text = "Sin conexión";
    else if (s.connectivity === "checking") text = "Comprobando…";
    else if (s.power === "on") text = plug ? "Encendido" : "Encendida";
    else if (s.power === "off") text = plug ? "Apagado" : "Apagada";
    else text = "Sin datos";
    const cls = ["conn-" + s.connectivity, "pw-" + s.power].join(" ");
    return { ...s, text, cls, isOn: s.power === "on", canControl: s.connectivity !== "offline" };
  }

  const offlineMessage = (name) => `${name || "Ese aparato"} no responde. Revisa el interruptor de pared o el Wi-Fi.`;

  // ---------- sectores y candados ----------
  const fold = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").trim();
  const PLUGS = "enchufes";
  const roomKey = (name) => "room:" + fold(name || "Sin nombre");

  // Candados por sector. Todo parte bloqueado; un sector abierto se cierra solo tras ttl ms sin usarlo.
  // timers inyectables para los tests.
  function SectorLocks(opts) {
    const o = opts || {};
    const ttl = o.ttl || 30000;
    const now = o.now || (() => Date.now());
    const setT = o.setTimer || ((f, ms) => setTimeout(f, ms));
    const clearT = o.clearTimer || ((t) => clearTimeout(t));
    const open = new Map(); // sector → { timer, until }
    const subs = new Set();
    const emit = () => { for (const f of [...subs]) { try { f(); } catch { /* */ } } };
    const arm = (k) => {
      const cur = open.get(k); if (cur) clearT(cur.timer);
      open.set(k, { until: now() + ttl, timer: setT(() => { open.delete(k); emit(); }, ttl) });
    };
    return {
      ttl,
      isLocked: (k) => !open.has(k),
      remaining: (k) => (open.has(k) ? Math.max(0, open.get(k).until - now()) : 0),
      unlock(k) { arm(k); emit(); },
      lock(k) { const cur = open.get(k); if (cur) { clearT(cur.timer); open.delete(k); emit(); } },
      toggle(k) { if (open.has(k)) this.lock(k); else this.unlock(k); },
      // Usar un sector abierto renueva sus 30 s; uno cerrado sigue cerrado
      touch(k) { if (open.has(k)) { arm(k); return true; } return false; },
      lockAll() { for (const v of open.values()) clearT(v.timer); const had = open.size; open.clear(); if (had) emit(); },
      unlockAll(keys) { for (const k of keys || []) arm(k); emit(); },
      openKeys: () => [...open.keys()],
      subscribe(f) { subs.add(f); return () => subs.delete(f); },
    };
  }

  // Aparatos para «prender/apagar todas»: solo luces (nunca enchufes), solo de sectores abiertos
  // y solo las que están en línea (online). Las que se están comprobando, sin datos o sin conexión
  // quedan fuera: se reintentan o se tocan de a una. keyOf(d) da el sector de cada aparato.
  function bulkTargets(devices, keyOf, isLocked) {
    return (devices || []).filter((d) => d.kind !== "plug" && !isLocked(keyOf(d)) && connectivityOf(d) === "online");
  }

  // ---------- mantener presionado (pantalla) ----------
  // el: elemento. onHold() tras ms sin mover el dedo; onTap() si se suelta antes.
  // onProgress(true|false) para dibujar el progreso. enabled() permite apagarlo (p. ej. al ubicar luces).
  // Reglas:
  // - Se sigue un solo puntero (pointerId); otros dedos se ignoran mientras ese gesto está en curso.
  // - Tras un «mantener», se ignora solo el click de ese mismo gesto. Si se suelta fuera (no llega click),
  //   el próximo pointerdown limpia la marca: el toque siguiente funciona normal.
  // - pointercancel / pointerleave / soltar limpian el estado y el temporizador.
  // setTimer/clearTimer se pueden inyectar para los tests.
  function pressable(el, opts) {
    const ms = opts.ms || 600;
    const setT = opts.setTimer || ((f, d) => setTimeout(f, d));
    const clearT = opts.clearTimer || ((t) => clearTimeout(t));
    const enabled = opts.enabled || (() => true);
    let timer = null, pid = null, sx = 0, sy = 0, swallowClick = false;
    const progress = (on) => { if (opts.onProgress) opts.onProgress(on); };
    // Termina el gesto en curso (sin toque ni «mantener»)
    const cancel = () => {
      if (timer !== null) { clearT(timer); timer = null; progress(false); }
      pid = null;
    };
    const mine = (e) => pid !== null && e.pointerId === pid;

    el.addEventListener("pointerdown", (e) => {
      if (!enabled() || (e.button != null && e.button > 0)) return;
      if (timer !== null && !mine(e)) return; // otro dedo mientras el primero mantiene: se ignora
      e.stopPropagation(); // un candado dentro de una habitación no activa también la habitación
      cancel();
      swallowClick = false; // gesto nuevo: un «mantener» anterior soltado fuera ya no suprime nada
      pid = e.pointerId != null ? e.pointerId : 1; sx = e.clientX || 0; sy = e.clientY || 0;
      progress(true);
      timer = setT(() => {
        timer = null; pid = null; swallowClick = true;
        progress(false);
        opts.onHold(e);
      }, ms);
    });
    el.addEventListener("pointermove", (e) => {
      if (timer !== null && mine(e) && Math.hypot((e.clientX || 0) - sx, (e.clientY || 0) - sy) > 12) cancel();
    });
    el.addEventListener("pointerup", (e) => { if (mine(e)) cancel(); });
    el.addEventListener("pointercancel", (e) => { if (pid === null || mine(e)) cancel(); });
    el.addEventListener("pointerleave", (e) => { if (mine(e)) cancel(); });
    el.addEventListener("contextmenu", (e) => { if (enabled()) e.preventDefault(); });
    el.addEventListener("click", (e) => {
      if (!enabled()) return;
      e.stopPropagation();
      if (swallowClick) { swallowClick = false; if (e.preventDefault) e.preventDefault(); return; }
      if (opts.onTap) opts.onTap(e);
    });
    // Teclado: Enter o Espacio = toque; Mayús+Enter o «L» = desbloquear (alternativa a mantener presionado)
    el.addEventListener("keydown", (e) => {
      if (!enabled()) return;
      if (["l", "L", "Enter", " "].includes(e.key)) e.stopPropagation();
      if (e.key === "l" || e.key === "L" || (e.key === "Enter" && e.shiftKey)) { e.preventDefault(); opts.onHold(e); }
      else if (e.key === "Enter" || e.key === " ") { e.preventDefault(); if (opts.onTap) opts.onTap(e); }
    });
    return { cancel, active: () => timer !== null };
  }

  return { FAILS_TO_OFFLINE, connectivityOf, normalize, nextConnectivity, markSeen, view, offlineMessage, fold, PLUGS, roomKey, SectorLocks, bulkTargets, pressable };
});
