// NEXUS Home - núcleo de la tablet 1.42: claves de estado visible, polling inteligente,
// navegación por intención y carga diferida de hojas pesadas. Lógica pura testeable en Node
// (module.exports) + cargador diferido solo en el navegador (window.NexusLazy).
(function (root, factory) {
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  else { root.NexusTablet = api; root.NexusLazy = api.lazy; }
})(typeof self !== "undefined" ? self : this, function (root) {
  "use strict";

  // ---------- polling inteligente ----------
  // Con WebSocket/push sano el polling es solo respaldo; oculto no se pide nada y al volver
  // visible (o reconectar) cada pantalla refresca al momento. Devuelve ms o null = no pedir.
  const POLL = {
    homeLive: 3 * 60 * 1000, homeDown: 30 * 1000,        // /api/home
    syncLive: 10 * 60 * 1000, syncDown: 60 * 1000,       // agenda + alarmas
    media: 5 * 1000,                                     // lo que suena (puente local)
    lightsOpen: 5 * 1000, lightsBack: 60 * 1000,         // aparatos LAN
    weather: 15 * 60 * 1000,
  };
  function pollDelay(kind, o) {
    const s = o || {};
    if (s.visible === false) return null;
    switch (kind) {
      case "home": return s.live ? POLL.homeLive : POLL.homeDown;
      case "sync": return s.live ? POLL.syncLive : POLL.syncDown;
      case "media": return POLL.media;
      case "lights": return s.open ? POLL.lightsOpen : POLL.lightsBack;
      case "weather": return POLL.weather;
      default: return null;
    }
  }

  // ---------- claves de estado visible ----------
  // Solo lo que se ve: ni W, ni lastSeenAt, ni energía acumulada obligan a redibujar.
  const connOf = (d) => (d && d.connectivity) || (d && (d.off === true || d.online === false) ? "offline" : d && (d.off === false || d.online === true) ? "online" : "unknown");
  const devVisible = (d, room) => [d && d.id, d && d.kind || "light", d && d.name || "", room || (d && d.room) || "",
    connOf(d), connOf(d) === "offline" ? "?" : d && d.on ? 1 : 0];
  // Plano: posición incluida por el llamador (marks); brillo/tono no se ven en el plano.
  function planKey(devices, marks, locksOpen, edit, namesOpen) {
    return JSON.stringify([
      (devices || []).map((d) => devVisible(d)),
      marks || {}, (locksOpen || []).slice().sort(), edit ? 1 : 0, namesOpen ? 1 : 0,
    ]);
  }
  // Habitaciones: brillo/tono sí se ven (sliders y %); los W del enchufe se actualizan en el
  // sitio sin rehacer tarjetas, así que tampoco entran en la clave.
  function roomsKey(devices, roomOf, locksOpen, notes) {
    return JSON.stringify([
      (devices || []).map((d) => [...devVisible(d, roomOf ? roomOf(d) : undefined),
        d && d.on && connOf(d) === "online" ? [d.brightness || 0, d.ct || 0] : 0,
        notes ? notes(d) || "" : ""]),
      (locksOpen || []).slice().sort(),
    ]);
  }
  // Principal: resumen visible de /api/home. Fuera: receipts, sugerencias, detalle de
  // powerMonth, listas completas más allá de lo que la tarjeta muestra.
  function homeKey(data, x) {
    if (!data) return "";
    const e = x || {}, p = data.power, pm = data.powerMonth && data.powerMonth.current;
    const pending = (data.shopping || []).filter((i) => !i.done);
    const notes = (data.notes || []).slice().sort((a, b) => (b.at || 0) - (a.at || 0));
    const voiceFirst = [...notes.filter((n) => n.kind === "voice"), ...notes.filter((n) => n.kind !== "voice")];
    return JSON.stringify([
      e.media || null, e.briefing || null, e.hour == null ? null : e.hour, e.day || null,
      (data.warnings || []).map((w) => [w.level, w.event]),
      e.ai || 0,
      (data.timers || []).map((t) => [t.id, t.label, t.endsAt]),
      voiceFirst.map((n) => [n.id, n.to, n.text || "", n.kind || "", n.seconds || 0]),
      e.plays || null, e.playing || null,
      (data.dates || []).filter((d) => d.inDays <= 1).slice(0, 2).map((d) => [d.inDays, d.kind, d.name, d.age || 0]),
      (data.chores || []).filter((c) => c.dueIn <= 0).slice(0, 3).map((c) => [c.id, c.name, c.who || "", c.dueIn]),
      (data.errands || []).map((r) => [r.id, r.to]),
      e.secondary || 0,
      Object.entries(data.presence || {}).map(([n, v]) => [n, v && v.home ? 1 : 0]).sort(),
      e.lights || null,
      p ? [p.now && p.now.h, p.now && Math.round(p.now.sek * 100), p.real && Math.round(p.real.now * 100),
        p.cheapestRest && p.cheapestRest.h, Math.round((p.avg || 0) * 100), p.hourlyContract ? 1 : 0,
        pm ? [Math.round(pm.kr), pm.why || ""] : null] : null,
      [pending.length, pending.slice(0, 2).map((i) => i.text)],
      (data.garbage || [])[0] ? [(data.garbage[0]).inDays, (data.garbage[0]).type, (data.garbage[0]).date] : null,
      (data.reminders || []).map((r) => [r.id, r.at, r.text]),
      (data.plants || []).map((pl) => [pl.id || pl.name, pl.pending ? 1 : 0, pl.dueIn, pl.late || 0]),
      data.menu && data.menu[0] ? data.menu[0].meal || "" : "",
      data.settings && data.settings.vacation ? [data.settings.vacation.from, data.settings.vacation.to] : null,
      (data.abroad || []).map((a) => [a.name, a.tz]),
    ]);
  }

  // Principal: máximo 3 tarjetas; el resto va a «+N» (nada desaparece sin avisar).
  // candidates: [{ id, urgent }] en orden de preferencia; lo urgente entra primero.
  function pickTiles(candidates, max) {
    const m = max == null ? 3 : max;
    const list = (candidates || []).filter(Boolean);
    const ranked = list.map((c, i) => [c, i]).sort((a, b) => (b[0].urgent ? 1 : 0) - (a[0].urgent ? 1 : 0) || a[1] - b[1]).map(([c]) => c);
    const shown = ranked.slice(0, m);
    // Se muestran en el orden de preferencia original, no en el de urgencia
    const shownIds = new Set(shown.map((c) => c.id));
    return { shown: list.filter((c) => shownIds.has(c.id)), overflow: list.filter((c) => !shownIds.has(c.id)) };
  }

  // Agrupa llamadas de layout en un solo frame (fitChips/fitLayout/fitAgenda).
  function rafBatch(fn, raf) {
    const schedule = raf || ((f) => (typeof requestAnimationFrame === "function" ? requestAnimationFrame(f) : setTimeout(f, 16)));
    let queued = false;
    const run = () => { queued = false; fn(); };
    return function () { if (!queued) { queued = true; schedule(run); } };
  }

  // ---------- navegación por intención (tablet) ----------
  // Alarmas, tareas, compras y Casa quedan a un toque desde la principal (línea de alarma,
  // tarjeta de compras, avisos de tareas y destino Casa); ningún destino duplica otro.
  const NAV = [
    { id: "hoy", label: "Hoy", icon: "sun", items: ["agenda", "alarmas", "clima", "avisos"] },
    { id: "casa", label: "Casa", icon: "home", items: ["plano", "habitaciones", "tele", "plantas", "presencia"] },
    { id: "familia", label: "Familia", icon: "note", items: ["compras", "notas", "menu", "tareas", "recados", "familia-lejos"] },
    { id: "energia", label: "Energía", icon: "bolt", items: ["luz", "consumo", "equipos", "programar", "nombrar", "luces"] },
    { id: "mas", label: "Más", icon: "menu", items: ["musica-tablet", "apps-tv", "invitado", "vacaciones", "sensor", "admin"] },
  ];

  // ---------- hojas pesadas diferidas ----------
  // Mismo patrón que el QR: script clásico con ?v=VERSION (meta nexus-assets), una sola vez,
  // orden y globales intactos; al cargar se inicializa con el contexto compartido si hace falta.
  const LAZY = {
    usage: { src: "js/usagechart.js", global: "NexusUsageChart" },
    agenda: { src: "js/agenda.js", global: "NexusAgenda", init: true },
    weather: { src: "js/weather.js", global: "NexusWeather", init: true },
    cook: { src: "js/cook.js", global: "NexusCook", init: true },
    tv: { src: "js/tv.js", global: "NexusTV", init: true },
    sensor: { src: "js/sensor.js", global: "NexusSensor", init: true },
    qrcode: { src: "js/qrcode.js", global: "qrcode" },
  };
  const lazyState = { loading: {}, inited: {} };
  function assetUrl(path) {
    const m = root.document && root.document.querySelector('meta[name="nexus-assets"]');
    const v = m && m.content;
    return v ? path + "?v=" + encodeURIComponent(v) : path;
  }
  function loadLazy(name) {
    const spec = LAZY[name];
    if (!spec) return Promise.reject(new Error("Hoja desconocida: " + name));
    const finish = () => {
      const mod = root[spec.global];
      if (spec.init && mod && mod.init && !lazyState.inited[name] && root.NEXUS) { lazyState.inited[name] = true; mod.init(root.NEXUS); }
      return mod;
    };
    if (root[spec.global]) return Promise.resolve(finish());
    if (lazyState.loading[name]) return lazyState.loading[name];
    lazyState.loading[name] = new Promise((ok, fail) => {
      const s = root.document.createElement("script");
      s.src = assetUrl(spec.src);
      s.onload = () => ok(finish());
      s.onerror = () => { delete lazyState.loading[name]; fail(new Error("No se pudo cargar " + spec.src)); };
      root.document.head.append(s);
    });
    return lazyState.loading[name];
  }
  // Precarga en reposo sin bloquear la primera pintura (Casa, sensor si está activado).
  function idle(fn, timeout) {
    if (typeof root.requestIdleCallback === "function") root.requestIdleCallback(fn, { timeout: timeout || 4000 });
    else setTimeout(fn, 1500);
  }

  return { POLL, pollDelay, planKey, roomsKey, homeKey, pickTiles, rafBatch, NAV, LAZY, assetUrl,
    lazy: { load: loadLazy, idle, spec: LAZY } };
});
