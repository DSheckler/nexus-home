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

  // ---------- habitaciones (compartido por tablet, celular y tests) ----------
  // Un color por lugar (el mismo en el plano, su candado y el celular); los enchufes tienen el suyo
  const ZONE_COLORS = { "salon": "#7f8a96", "cocina": "#d9822b", "dormitorio 1": "#4f86e0", "dormitorio 2": "#8e62d0", "recibidor": "#3fa88c", "bano": "#2fa3c7" };
  const SPARE = ["#c75b7a", "#8a9a3b", "#b8873a", "#4fa7a0", "#a06bb5"];
  const PLUG_COLOR = "#e0457b";
  function zoneColor(name) {
    const f = fold(name || "");
    if (ZONE_COLORS[f]) return ZONE_COLORS[f];
    let h = 0; for (const ch of f) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return SPARE[h % SPARE.length];
  }
  const isPlug = (d) => !!d && d.kind === "plug";
  const roomName = (d, roomOf) => (roomOf ? roomOf(d) : d.room) || String(d.name || "").trim() || "Sin nombre";
  // Sector de un aparato: su habitación, o «enchufes» para todos los enchufes
  const sectorOf = (d, roomOf) => isPlug(d) ? PLUGS : roomKey(roomName(d, roomOf));
  const byName = (a, b) => String(a.name || "").localeCompare(String(b.name || ""), "es", { numeric: true });

  // Tarjetas: una por habitación (solo luces) y una para los enchufes al final
  function groupRooms(devices, roomOf) {
    const m = new Map();
    for (const d of devices || []) {
      if (isPlug(d)) continue;
      const name = roomName(d, roomOf), key = roomKey(name);
      if (!m.has(key)) m.set(key, { key, name, plug: false, color: zoneColor(name), devices: [] });
      m.get(key).devices.push(d);
    }
    const rooms = [...m.values()].sort((a, b) => (a.name === "Sin nombre") - (b.name === "Sin nombre") || a.name.localeCompare(b.name, "es"));
    rooms.forEach((r) => r.devices.sort(byName));
    const plugs = (devices || []).filter(isPlug).sort(byName);
    if (plugs.length) rooms.push({ key: PLUGS, name: "Enchufes", plug: true, color: PLUG_COLOR, devices: plugs });
    return rooms;
  }

  // Resumen en palabras: «2 encendidas · 1 sin conexión», «Todas apagadas»…
  function roomSummary(devs, plug) {
    const c = { on: 0, off: 0, checking: 0, offline: 0, unknown: 0 };
    for (const d of devs || []) {
      const v = view(d);
      if (v.connectivity === "offline") c.offline++;
      else if (v.connectivity === "checking") c.checking++;
      else if (v.power === "on") c.on++;
      else if (v.power === "off") c.off++;
      else c.unknown++;
    }
    const n = (devs || []).length;
    const w = (k, one, many) => (k === 1 ? "1 " + one : k + " " + many);
    let text;
    if (!n) text = "Sin aparatos";
    else if (n === 1) text = view(devs[0]).text;
    else if (c.on === n) text = plug ? "Todos encendidos" : "Todas encendidas";
    else if (c.off === n) text = plug ? "Todos apagados" : "Todas apagadas";
    else {
      const parts = [];
      if (c.on) parts.push(w(c.on, plug ? "encendido" : "encendida", plug ? "encendidos" : "encendidas"));
      if (c.off) parts.push(w(c.off, plug ? "apagado" : "apagada", plug ? "apagados" : "apagadas"));
      if (c.checking) parts.push(c.checking + " comprobando");
      if (c.offline) parts.push(c.offline + " sin conexión");
      if (c.unknown) parts.push(c.unknown + " sin datos");
      text = parts.join(" · ");
    }
    return { ...c, total: n, text };
  }

  // «hace 5 min», sin inventar precisión
  function agoText(ms) {
    const s = Math.max(0, ms) / 1000;
    if (s < 90) return "hace un momento";
    const m = Math.round(s / 60);
    if (m < 60) return `hace ${m} min`;
    const h = Math.round(m / 60);
    if (h < 36) return `hace ${h} h`;
    const d = Math.round(h / 24);
    return d === 1 ? "hace 1 día" : `hace ${d} días`;
  }
  // Solo si se sabe cuándo contestó por última vez
  function seenText(d, now) {
    const v = normalize(d);
    if (!v.lastSeenAt) return "";
    const t = (now == null ? Date.now() : now) - v.lastSeenAt;
    if (v.connectivity === "offline") return "sin conexión desde " + agoText(t);
    if (v.connectivity === "checking" || v.connectivity === "unknown") return "última respuesta " + agoText(t);
    return "";
  }

  // Orden con ids explícitos: strings acotados, sin repetir, como mucho 40. Con más de un aparato
  // los enchufes quedan fuera (nunca en grupo); un solo enchufe por id sí se permite.
  const MAX_IDS = 40;
  function cleanIds(ids) {
    if (!Array.isArray(ids)) return null;
    const out = [];
    for (const x of ids) {
      if (typeof x !== "string") continue;
      const id = x.trim().slice(0, 40);
      if (id && !out.includes(id)) out.push(id);
      if (out.length >= MAX_IDS) break;
    }
    return out;
  }
  function idsTargets(devices, ids) {
    const want = cleanIds(ids) || [];
    const list = (devices || []).filter((d) => want.includes(d.id));
    return list.length > 1 ? list.filter((d) => !isPlug(d)) : list;
  }

  // Resultado de una orden a varios aparatos: «3 de 4 respondieron; 1 no respondió». Sin fallos: ""
  function partialMessage(total, failed) {
    const n = Math.max(0, Math.floor(Number(total) || 0)), f = Math.min(n, Math.max(0, Math.floor(Number(failed) || 0)));
    if (!f || !n) return "";
    if (f === n) return n === 1 ? "No respondió." : `Ninguno de los ${n} respondió.`;
    const ok = n - f;
    return `${ok} de ${n} ${ok === 1 ? "respondió" : "respondieron"}; ${f} no ${f === 1 ? "respondió" : "respondieron"}.`;
  }

  // ---------- mantener presionado (pantalla) ----------
  // el: elemento. onHold() tras ms sin mover el dedo; onTap() si se suelta antes.
  // onProgress(true|false) para dibujar el progreso. enabled() permite apagarlo (p. ej. al ubicar luces).
  // Reglas:
  // - Un gesto es de un solo puntero (pointerId) y dura desde pointerdown hasta su pointerup,
  //   pointercancel o pointerleave, aunque el «mantener» ya se haya cumplido.
  // - Mientras dura, otros dedos se ignoran: no inician otro gesto y sus clicks no cuentan como toque.
  // - Tras un «mantener» se ignora solo el click de ese mismo gesto; el próximo gesto parte limpio.
  // - Si un gesto quedó colgado (el elemento no recibió el final), se descarta tras staleMs.
  // setTimer/clearTimer/now se pueden inyectar para los tests.
  // ¿El evento viene de un control propio (botón, slider, enlace…) dentro del elemento?
  // Entonces es de ese control: la tarjeta que lo contiene no lo toma como toque ni como «mantener».
  const CONTROLS = "button, input, select, textarea, a[href]";
  function fromControl(e, root) {
    const t = e && e.target;
    if (!t || t === root || typeof t.closest !== "function") return false;
    const c = t.closest(CONTROLS);
    return !!c && c !== root;
  }

  function pressable(el, opts) {
    const ms = opts.ms || 600;
    const staleMs = opts.staleMs || 15000;
    const setT = opts.setTimer || ((f, d) => setTimeout(f, d));
    const clearT = opts.clearTimer || ((t) => clearTimeout(t));
    const now = opts.now || (() => Date.now());
    const enabled = opts.enabled || (() => true);
    const ignore = opts.ignore || (() => false); // eventos que pertenecen a otro control (no se tocan)
    let timer = null, pid = null, startAt = 0, sx = 0, sy = 0, swallowClick = false;
    const progress = (on) => { if (opts.onProgress) opts.onProgress(on); };
    const stopTimer = () => { if (timer !== null) { clearT(timer); timer = null; progress(false); } };
    // Termina el gesto en curso (sin toque ni «mantener» nuevos)
    const end = () => { stopTimer(); pid = null; };
    const mine = (e) => pid !== null && e.pointerId === pid;
    const busy = () => pid !== null && now() - startAt < staleMs;

    el.addEventListener("pointerdown", (e) => {
      if (!enabled() || (e.button != null && e.button > 0) || ignore(e)) return;
      e.stopPropagation(); // un candado dentro de una habitación no activa también la habitación
      if (busy() && !mine(e)) return; // otro dedo mientras el primero sigue apoyado: se ignora
      end();
      swallowClick = false; // gesto nuevo: lo de antes ya no suprime nada
      pid = e.pointerId != null ? e.pointerId : 1; startAt = now(); sx = e.clientX || 0; sy = e.clientY || 0;
      progress(true);
      timer = setT(() => {
        timer = null; swallowClick = true; // el gesto sigue hasta que se levante el dedo
        progress(false);
        opts.onHold(e);
      }, ms);
    });
    el.addEventListener("pointermove", (e) => {
      if (timer !== null && mine(e) && Math.hypot((e.clientX || 0) - sx, (e.clientY || 0) - sy) > 12) stopTimer();
    });
    el.addEventListener("pointerup", (e) => { if (mine(e)) end(); });
    el.addEventListener("pointercancel", (e) => { if (mine(e)) end(); });
    el.addEventListener("pointerleave", (e) => { if (mine(e)) end(); });
    el.addEventListener("contextmenu", (e) => { if (enabled() && !ignore(e)) e.preventDefault(); });
    el.addEventListener("click", (e) => {
      if (!enabled() || ignore(e)) return;
      e.stopPropagation();
      // Click de otro dedo mientras el primero sigue apoyado, o el click de un «mantener»: no es un toque
      if (busy()) { if (e.preventDefault) e.preventDefault(); return; }
      if (swallowClick) { swallowClick = false; if (e.preventDefault) e.preventDefault(); return; }
      if (opts.onTap) opts.onTap(e);
    });
    // Teclado: Enter o Espacio = toque; Mayús+Enter o «L» = desbloquear (alternativa a mantener presionado)
    el.addEventListener("keydown", (e) => {
      if (!enabled() || ignore(e)) return;
      if (["l", "L", "Enter", " "].includes(e.key)) e.stopPropagation();
      if (e.key === "l" || e.key === "L" || (e.key === "Enter" && e.shiftKey)) { e.preventDefault(); opts.onHold(e); }
      else if (e.key === "Enter" || e.key === " ") { e.preventDefault(); if (opts.onTap) opts.onTap(e); }
    });
    return { cancel: end, active: () => pid !== null };
  }

  return { FAILS_TO_OFFLINE, connectivityOf, normalize, nextConnectivity, markSeen, view, offlineMessage, fold, PLUGS, roomKey, SectorLocks, bulkTargets, pressable,
    ZONE_COLORS, PLUG_COLOR, zoneColor, sectorOf, groupRooms, roomSummary, agoText, seenText, MAX_IDS, cleanIds, idsTargets, fromControl, partialMessage };
});
