// NEXUS Home - luces Shelly de la casa (API local, sin nube ni claves).
// La app de la tablet busca las ampolletas en la red y les habla directo. Cada ampolleta guarda
// su propio nombre (por ejemplo «Cocina 2»). La habitación sale de dónde está en el plano; si no
// está ubicada, del nombre. Las de una misma habitación se controlan juntas o una por una.
// Los celulares mandan las órdenes por el servidor y la tablet las ejecuta.
(function () {
  "use strict";

  const DS = window.NexusDevState;
  let N = null, seq = 0, scanning = null, pollTimer = null, lastReport = "", lastPower = "", lastPowerAt = 0;
  const pending = new Map();
  const bridge = () => window.NexusAndroid && window.NexusAndroid.lightCommand ? window.NexusAndroid : null;
  const KEY = "nexus.lights";
  let bulbs = (() => { try { return JSON.parse(localStorage.getItem(KEY) || "[]"); } catch { return []; } })();
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(bulbs)); } catch { /* */ } };
  const fold = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").trim();
  const TONES = { calida: 2700, neutra: 4000, fria: 6500 };
  // 2700 K = 100 % cálida; 6500 K = 0 % cálida
  const warmPct = (ct) => Math.round((6500 - Number(ct)) / 38);
  // Marcas cada 25 % bajo los controles deslizantes
  function ticks() {
    const h = N.h;
    return h("div", { hidden: true },
      h("datalist", { id: "ticks100" }, ...[1, 25, 50, 75, 100].map((v) => h("option", { value: String(v) }))),
      h("datalist", { id: "ticksCt" }, ...[2700, 3650, 4600, 5550, 6500].map((v) => h("option", { value: String(v) }))));
  }

  // Plano de la casa (copia local, para saber en qué habitación está cada ampolleta)
  const PKEY = "nexus.floorplan";
  let plan = (() => { try { return JSON.parse(localStorage.getItem(PKEY) || "null"); } catch { return null; } })();
  const savePlan = (p) => { plan = p; try { localStorage.setItem(PKEY, JSON.stringify(p)); } catch { /* */ } };
  const roomAt = (p, x, y) => ((p && p.rooms) || []).find((r) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h);
  // «Cocina 2» → «Cocina»; «Dormitorio 2 A» → «Dormitorio 2»
  const baseName = (n) => String(n || "").replace(/ (\d{1,2}|[A-Z])$/, "").trim();
  function roomOf(b) {
    const m = plan && plan.marks && plan.marks[b.id];
    if (m) { const r = roomAt(plan, m.x, m.y); if (r) return r.name; }
    const rooms = (plan && plan.rooms) || [];
    const r = rooms.find((x) => fold(x.name) === fold(b.name)) || rooms.find((x) => b.name && fold(x.name) === fold(baseName(b.name)));
    return r ? r.name : "";
  }
  // Nombre puesto por NEXUS (vacío o de una habitación): se puede renumerar; uno propio («Lámpara de pie») no se toca
  const isAuto = (name) => !name || ((plan && plan.rooms) || []).some((r) => fold(r.name) === fold(name) || fold(r.name) === fold(baseName(name)));
  // Numera las ampolletas de cada habitación según su posición (de arriba abajo, de izquierda a derecha)
  // also: ids que cuentan como nombre automático aunque ya no lo parezcan (al renombrar una habitación,
  // «Cocina 1» pasa a llamarse como la habitación nueva)
  async function renumber(rooms, also) {
    if (!plan) return;
    const list = rooms || (plan.rooms || []).map((r) => r.name);
    let failed = null;
    for (const room of new Set(list.filter(Boolean))) {
      const mine = lightsOnly().filter((b) => roomOf(b) === room && (isAuto(b.name) || (also && also.has(b.id))));
      const at = (b) => (plan.marks || {})[b.id] || { x: 999, y: 999 };
      mine.sort((a, b) => at(a).y - at(b).y || at(a).x - at(b).x);
      const letters = /\d$/.test(room);
      for (let i = 0; i < mine.length; i++) {
        const want = mine.length === 1 ? room : room + " " + (letters ? String.fromCharCode(65 + i) : i + 1);
        // Una luz sin conexión no se puede renombrar: se sigue con las demás y se avisa al final
        if (mine[i].name !== want) { try { await rename(mine[i], want); } catch (e) { failed = failed || e; } }
      }
    }
    if (failed) throw failed;
  }

  // Respuesta de la app: done(id, ok, texto)
  function done(id, ok, text) {
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id); clearTimeout(p.timer);
    (ok ? p.resolve : p.reject)(ok ? text : new Error(text || "La ampolleta no responde"));
  }
  function call(fn, ms) {
    return new Promise((resolve, reject) => {
      const id = "li" + (++seq);
      const timer = setTimeout(() => { pending.delete(id); reject(new Error("La ampolleta no responde")); }, ms || 15000);
      pending.set(id, { resolve, reject, timer });
      let ok = true;
      try { ok = fn(id); } catch { ok = false; }
      if (ok === false) { clearTimeout(timer); pending.delete(id); reject(new Error("Orden no válida")); }
    });
  }
  const cmd = (ip, action, arg) => call((id) => bridge().lightCommand(ip, action, typeof arg === "string" ? arg : JSON.stringify(arg || {}), id));
  // RPC con lista fija de métodos (app 2.2+). Con la app anterior solo hay luces CCT.
  const hasRpc = () => !!(bridge() && bridge().shellyRpc);
  const rpc = (ip, method, params) => call((id) => bridge().shellyRpc(ip, method, JSON.stringify(params || {}), id)).then((t) => JSON.parse(t || "{}"));
  const isPlug = (b) => b.kind === "plug";
  const lightsOnly = () => bulbs.filter((b) => !isPlug(b));
  const plugsOnly = () => bulbs.filter(isPlug);
  const COMP = { cct: "CCT", light: "Light", switch: "Switch" };
  async function status(b) {
    if (hasRpc()) return rpc(b.ip, (COMP[b.comp] || "CCT") + ".GetStatus", { id: b.cid || 0 });
    return JSON.parse(await cmd(b.ip, "status"));
  }
  async function setDev(b, args) {
    if (!hasRpc()) return cmd(b.ip, "set", args);
    const comp = COMP[b.comp] || "CCT";
    const p = { id: b.cid || 0 };
    if (args.on !== undefined) p.on = args.on;
    if (comp !== "Switch" && args.brightness) p.brightness = args.brightness;
    if (comp === "CCT" && args.ct) p.ct = args.ct;
    if (Object.keys(p).length === 1) return null;
    return rpc(b.ip, comp + ".Set", p);
  }

  // Busca todas las luces de la red (tarda ~10 s); conserva el orden conocido
  function scan() {
    const b = bridge();
    if (!b) return Promise.reject(new Error("Solo funciona en la app de la tablet"));
    if (scanning) return scanning;
    scanning = call((id) => { b.lightScan(id); return true; }, 40000).then((txt) => {
      const found = JSON.parse(txt || "[]").map((f) => ({ kind: "light", comp: "cct", cid: 0, ...f }));
      if (found.length) {
        // Las que ya conocíamos y no contestaron esta vez se conservan (sin conexión) hasta la próxima
        const seen = new Set(found.map((b) => b.id));
        const kept = bulbs.filter((b) => !seen.has(b.id)).map((b) => DS.markSeen({ ...b }, false));
        // La búsqueda no trae el contador de energía: se conserva el último leído
        const prev = new Map(bulbs.map((b) => [b.id, b]));
        found.forEach((f) => { const o = prev.get(f.id); if (o && o.energy != null && f.energy == null) f.energy = o.energy; DS.markSeen(f, true); });
        bulbs = found.concat(kept).sort((a, b2) => a.id.localeCompare(b2.id));
        save(); changed();
      }
      return bulbs;
    }).finally(() => { scanning = null; });
    return scanning;
  }

  // Grupos por habitación (o por nombre si no está en el plano); las sin nombre van juntas
  function groups() {
    const m = new Map();
    for (const b of lightsOnly().sort((a, c) => (a.name || "").localeCompare(c.name || "", "es", { numeric: true }))) {
      const name = roomOf(b) || (b.name || "").trim() || "Sin nombre";
      const k = fold(name);
      if (!m.has(k)) m.set(k, { name, bulbs: [] });
      m.get(k).bulbs.push(b);
    }
    return [...m.values()].sort((a, b) => (a.name === "Sin nombre") - (b.name === "Sin nombre") || a.name.localeCompare(b.name, "es"));
  }

  // kind: "plug" = solo enchufes; sin kind, «todas» y las habitaciones son solo luces
  // (un enchufe puede tener el refrigerador: nunca se apaga en grupo)
  function targets(t, kind) {
    const pool = kind === "plug" ? plugsOnly() : kind === "light" ? lightsOnly() : bulbs;
    if (!t || t === "all" || /^tod/.test(fold(t))) return kind === "plug" ? [] : lightsOnly();
    const f = fold(t);
    const byId = bulbs.filter((b) => b.id === t);
    if (byId.length) return byId;
    const byRoom = (kind ? pool : lightsOnly()).filter((b) => fold(roomOf(b)) === f);
    if (byRoom.length) return byRoom;
    let hit = pool.filter((b) => fold(b.name) === f);
    if (!hit.length) hit = pool.filter((b) => b.name && (fold(b.name).includes(f) || f.includes(fold(b.name))));
    return hit;
  }

  async function setOne(b, args, retried) {
    try { await setDev(b, args); }
    catch (e) {
      if (retried) throw e;
      // Puede que la ampolleta haya cambiado de dirección: se busca de nuevo y se reintenta
      await scan().catch(() => {});
      const again = bulbs.find((x) => x.id === b.id);
      if (!again || again.ip === b.ip) throw e;
      await setOne(again, args, true);
    }
  }

  // cmd: { target: "all" | nombre | id, on?, toggle?, brightness?, ct?, tone? }
  async function apply(c) {
    if (!bridge()) throw new Error("Las luces se controlan desde la app de la tablet");
    if (c.schedule) return addSchedule(c.schedule);
    if (c.unschedule) return delSchedule(c.unschedule);
    if (!bulbs.length) await scan();
    // ids: lista ya filtrada (p. ej. «todas» solo en sectores desbloqueados, nunca enchufes)
    // Con varios ids los enchufes quedan fuera (nunca en grupo); un solo enchufe por id sí
    const list = Array.isArray(c.ids) ? DS.idsTargets(bulbs, c.ids) : targets(c.target, c.kind);
    const what = c.kind === "plug" ? "el enchufe" : "la luz";
    if (!list.length) throw new Error(c.target && c.target !== "all" ? `No encuentro ${what} «${c.target}»` : c.kind === "plug" ? "Los enchufes se prenden y apagan de a uno" : "No encontré luces en la red");
    const args = {};
    let on = typeof c.on === "boolean" ? c.on : undefined;
    if (c.toggle) on = !list.some((b) => b.on);
    const br = Number(c.brightness), ct = Number(c.ct) || TONES[fold(c.tone)] || 0;
    if (br > 0) { args.brightness = Math.max(1, Math.min(100, Math.round(br))); if (on === undefined && !c.stay) on = true; }
    if (ct) { args.ct = Math.max(2700, Math.min(6500, Math.round(ct))); if (on === undefined && !c.stay) on = true; }
    if (on !== undefined) args.on = on;
    if (!Object.keys(args).length) throw new Error("Orden no válida");
    // Se muestra el cambio al instante; si un aparato no responde, vuelve a como estaba
    const before = list.map((b) => b.on);
    if (args.on !== undefined) { list.forEach((b) => { b.on = args.on; }); redraw(); }
    const res = await Promise.allSettled(list.map((b) => setOne(b, args)));
    // Si falló, vuelve a como estaba. Se usa el aparato actual: una búsqueda en la red durante
    // el reintento puede haber reemplazado la lista por copias.
    list.forEach((b, i) => {
      const cur = bulbs.find((x) => x.id === b.id) || b, ok = res[i].status === "fulfilled";
      if (!ok) { b.on = before[i]; cur.on = before[i]; }
      DS.markSeen(cur, ok);
    });
    list.forEach((b, i) => {
      if (res[i].status !== "fulfilled") return;
      const cur = bulbs.find((x) => x.id === b.id);
      if (!cur) return;
      if (args.on !== undefined) cur.on = args.on;
      if (args.brightness) cur.brightness = args.brightness;
      if (args.ct) cur.ct = args.ct;
    });
    save(); changed();
    const bad = res.filter((r) => r.status !== "fulfilled").length;
    if (bad === list.length) throw new Error(bad === 1 ? (isPlug(list[0]) ? "El enchufe no responde" : "La ampolleta no responde") : "No responden");
    return { count: list.length - bad, failed: bad, on: args.on };
  }

  // Estado real de cada una (por si alguien usó el interruptor o la app de Shelly).
  // Una sola consulta a la vez: si ya hay una en curso, las demás esperan esa misma
  // (así dos consultas simultáneas no cuentan como dos fallas seguidas de un aparato).
  let polling = null;
  function poll() {
    if (polling) return polling;
    polling = pollOnce().finally(() => { polling = null; });
    return polling;
  }
  async function pollOnce() {
    if (!bridge() || !bulbs.length || document.hidden) return;
    let lost = false;
    await Promise.all(bulbs.map(async (b) => {
      try {
        const s = await status(b);
        b.on = !!s.output; b.brightness = s.brightness; b.ct = s.ct; b.power = s.apower || 0; if (s.aenergy && s.aenergy.total != null) b.energy = s.aenergy.total;
        DS.markSeen(b, true);
      } catch { DS.markSeen(b, false); if (b.off) lost = true; }
    }));
    // Si alguna no contesta (p. ej. la apagaron en el interruptor) se busca de nuevo, pero como mucho cada 10 min
    if (lost && Date.now() - lastRescan > 10 * 60 * 1000) { lastRescan = Date.now(); await scan().catch(() => {}); }
    if (hasRpc() && Date.now() - lastSched > 15 * 60 * 1000) { lastSched = Date.now(); await loadSchedules().catch(() => {}); }
    save(); changed();
    // Contador de energía de cada ampolleta (Wh acumulados): se manda cada 30 min
    if (Date.now() - lastEnergy > 29 * 60 * 1000) {
      const energy = {};
      bulbs.forEach((b) => { if (!b.off && b.energy != null) energy[b.id] = Math.round(b.energy * 10) / 10; });
      if (Object.keys(energy).length) { lastEnergy = Date.now(); report({ energy }); }
    }
  }
  let lastEnergy = 0, lastRescan = 0, lastSched = 0;

  // Reintento de un aparato sin conexión (botón «Reintentar»): consulta solo ese
  async function retry(id) {
    const b = bulbs.find((x) => x.id === id);
    if (!b) return false;
    if (!bridge()) { changed(); return false; }
    b.connectivity = "checking"; redraw();
    let ok = false;
    try {
      const s = await status(b);
      b.on = !!s.output; b.brightness = s.brightness; b.ct = s.ct; b.power = s.apower || 0;
      ok = true;
    } catch { /* sigue sin contestar */ }
    b.fails = ok ? 0 : Math.max(b.fails || 0, DS.FAILS_TO_OFFLINE - 1);
    DS.markSeen(b, ok);
    save(); changed();
    return ok;
  }

  async function rename(b, name) {
    await cmd(b.ip, "name", name);
    b.name = name.trim();
    save(); changed();
  }

  // Avisa al servidor (para los celulares y la voz) solo si algo cambió
  function report(extra) {
    if (!N || !bridge()) return;
    const list = bulbs.map((b) => ({ id: b.id, kind: b.kind || "light", name: b.name || "", room: roomOf(b), on: !!b.on, brightness: b.brightness || 0, ct: b.ct || 0, power: Math.round(b.power || 0), off: DS.connectivityOf(b) === "offline", connectivity: DS.connectivityOf(b), lastSeenAt: b.lastSeenAt || 0 }));
    // El consumo cambia a cada rato: si solo cambió eso, se avisa como mucho cada 30 s
    const key = JSON.stringify(list.map((x) => ({ ...x, power: 0, lastSeenAt: 0 })));
    const pw = list.map((x) => x.power).join(",");
    if (!extra && key === lastReport && (pw === lastPower || Date.now() - lastPowerAt < 30000)) return;
    lastReport = key; lastPower = pw; lastPowerAt = Date.now();
    N.api("/api/lights/state", { method: "POST", body: { bulbs: list, schedules: schedList, ...(extra || {}) } }).catch(() => { lastReport = ""; });
  }

  let listeners = [];
  const redraw = () => { listeners = listeners.filter((f) => { try { return f() !== false; } catch { return false; } }); };
  function changed() {
    report();
    listeners = listeners.filter((f) => { try { return f() !== false; } catch { return false; } });
    if (window.NexusHome && window.NexusHome.refreshLights) window.NexusHome.refreshLights();
  }

  // Orden desde la voz o el asistente: { target, on, toggle, brightness, tone }
  async function fromVoice(o) {
    if (!o) return;
    try { await apply(o); } catch (e) { N.toast("Luces: " + e.message); }
  }

  // Orden que llega de un celular por el servidor
  const seen = new Set();
  async function fromPhone(m) {
    if (m.id) { if (seen.has(m.id)) return; seen.add(m.id); if (seen.size > 200) seen.delete(seen.values().next().value); }
    try { const r = await apply(m.cmd || {}); report({ id: m.id, ok: true, msg: r && r.failed ? `${r.failed} no respondieron` : (r && r.msg) || "" }); }
    catch (e) { report({ id: m.id, ok: false, msg: e.message }); }
  }

  const onCount = () => lightsOnly().filter((b) => b.on && !b.off).length;
  const watts = () => bulbs.filter((b) => !b.off).reduce((t, b) => t + (b.power || 0), 0);

  // ---------- programaciones (las guarda y ejecuta cada equipo Shelly, aunque la tablet esté apagada) ----------
  // Cada programación vive en el equipo: { id, enable, timespec "s m h día mes díasSemana", calls }
  const DOW = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];
  const DAYS = { daily: "*", weekdays: "MON,TUE,WED,THU,FRI", weekend: "SAT,SUN" };
  const DAY_ES = { SUN: "domingo", MON: "lunes", TUE: "martes", WED: "miércoles", THU: "jueves", FRI: "viernes", SAT: "sábado" };
  const ONCE = "nexus.once";
  let schedList = [];
  const onceList = () => { try { return JSON.parse(localStorage.getItem(ONCE) || "[]"); } catch { return []; } };
  const saveOnce = (l) => { try { localStorage.setItem(ONCE, JSON.stringify(l)); } catch { /* */ } };
  const two = (n) => String(n).padStart(2, "0");

  function describeSpec(ts) {
    const p = String(ts || "").split(/\s+/);
    if (p.length < 6 || !/^\d+$/.test(p[1]) || !/^\d+$/.test(p[2])) return { time: "", days: "", text: ts };
    const time = two(p[2]) + ":" + two(p[1]);
    let days;
    if (p[3] !== "*" && p[4] !== "*") days = `el ${Number(p[3])}/${Number(p[4])}`;
    else if (p[5] === "*" || p[5].split(",").length === 7 || p[5] === "0-6") days = "todos los días";
    else if (p[5] === DAYS.weekdays || p[5] === "MON-FRI" || p[5] === "1-5" || p[5] === "1,2,3,4,5") days = "de lunes a viernes";
    else if (p[5] === DAYS.weekend || p[5] === "SUN,SAT" || p[5] === "0,6") days = "sábados y domingos";
    else days = "los " + p[5].split(",").map((d) => DAY_ES[d] || d).join(", ");
    return { time, days, once: p[3] !== "*" };
  }

  async function loadSchedules() {
    if (!hasRpc()) return schedList;
    const devs = new Map();
    for (const b of bulbs) if (!b.off && !devs.has(b.ip)) devs.set(b.ip, b);
    const out = [];
    await Promise.all([...devs.keys()].map(async (ip) => {
      try {
        const r = await rpc(ip, "Schedule.List", {});
        for (const j of r.jobs || []) {
          const ids = [];
          let on = null;
          for (const c of j.calls || []) {
            const comp = String(c.method || "").split(".")[0].toLowerCase();
            const cid = (c.params && c.params.id) || 0;
            const d = bulbs.find((b) => b.ip === ip && (b.comp || "cct") === comp && (b.cid || 0) === cid);
            if (d) ids.push(d.id);
            if (c.params && typeof c.params.on === "boolean") on = c.params.on;
          }
          // Solo las que prenden o apagan una luz o enchufe conocido (los equipos traen otras internas)
          if (!ids.length || on === null) continue;
          const d = describeSpec(j.timespec);
          out.push({ ip, sid: j.id, enable: !!j.enable, timespec: j.timespec, ids, on, time: d.time, days: d.days, once: !!d.once });
        }
      } catch { /* sin conexión */ }
    }));
    // Las de «una vez» que ya pasaron se borran
    const keep = [], gone = new Set();
    for (const o of onceList()) {
      if (o.at < Date.now()) { await rpc(o.ip, "Schedule.Delete", { id: o.sid }).catch(() => {}); gone.add(o.ip + "#" + o.sid); }
      else keep.push(o);
    }
    saveOnce(keep);
    schedList = groupSchedules(out.filter((x) => !gone.has(x.ip + "#" + x.sid)));
    lastSched = Date.now();
    lastReport = "";
    changed();
    return schedList;
  }

  // Las mismas programaciones en varias ampolletas de una habitación se muestran como una sola
  function groupSchedules(list) {
    const m = new Map();
    for (const s of list) {
      const devs = s.ids.map((id) => bulbs.find((b) => b.id === id)).filter(Boolean);
      const room = devs.length && devs.every((d) => !isPlug(d) && roomOf(d) && roomOf(d) === roomOf(devs[0])) ? roomOf(devs[0]) : "";
      const key = [s.timespec, s.on, room || s.ids.join(",")].join("|");
      if (!m.has(key)) m.set(key, { key, timespec: s.timespec, time: s.time, days: s.days, once: s.once, on: s.on, enable: s.enable, room, ids: [], parts: [] });
      const g = m.get(key);
      g.ids.push(...s.ids); g.parts.push({ ip: s.ip, sid: s.sid });
      g.enable = g.enable && s.enable;
    }
    for (const g of m.values()) {
      const devs = g.ids.map((id) => bulbs.find((b) => b.id === id)).filter(Boolean);
      const total = g.room ? lightsOnly().filter((b) => roomOf(b) === g.room).length : 0;
      g.label = g.room && devs.length === total ? (total > 1 ? "Luces de " : "Luz de ") + g.room : devs.map((d) => d.name || "sin nombre").join(", ") || "Equipo";
      g.plug = devs.some(isPlug);
    }
    return [...m.values()].sort((a, b) => a.time.localeCompare(b.time));
  }

  // s: { target, kind?, on, time "HH:MM", days: daily|weekdays|weekend|once|"MON,WED" }
  async function addSchedule(s) {
    if (!hasRpc()) throw new Error("Para programar hay que actualizar la app de la tablet");
    if (!bulbs.length) await scan();
    const list = targets(s.target, s.kind);
    if (!list.length) throw new Error(`No encuentro «${s.target}»`);
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(s.time || ""));
    if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw new Error("Hora no válida");
    const hh = Number(m[1]), mm = Number(m[2]);
    let spec, at = 0;
    if (s.days === "once" || !s.days) {
      const d = new Date(); d.setHours(hh, mm, 0, 0);
      if (d.getTime() <= Date.now() + 30000) d.setDate(d.getDate() + 1);
      spec = `0 ${mm} ${hh} ${d.getDate()} ${d.getMonth() + 1} *`;
      at = d.getTime() + 2 * 60 * 1000;
    } else {
      const dw = DAYS[s.days] || String(s.days).split(",").filter((x) => DOW.includes(x)).join(",");
      if (!dw) throw new Error("Días no válidos");
      spec = `0 ${mm} ${hh} * * ${dw}`;
    }
    const on = s.on !== false;
    const byIp = new Map();
    for (const b of list) { if (!byIp.has(b.ip)) byIp.set(b.ip, []); byIp.get(b.ip).push(b); }
    let ok = 0;
    for (const [ip, devs] of byIp) {
      try {
        // Sin zona horaria el equipo no sabe qué hora es aquí
        const cfg = await rpc(ip, "Sys.GetConfig", {});
        if (!cfg.location || !cfg.location.tz) await rpc(ip, "Sys.SetConfig", { config: { location: { tz: "Europe/Stockholm" } } });
        const calls = devs.map((b) => {
          const comp = COMP[b.comp] || "CCT";
          const p = { id: b.cid || 0, on };
          if (on && comp !== "Switch" && s.brightness) p.brightness = Math.max(1, Math.min(100, Number(s.brightness)));
          return { method: comp + ".Set", params: p };
        });
        const r = await rpc(ip, "Schedule.Create", { enable: true, timespec: spec, calls });
        if (at) saveOnce(onceList().concat({ ip, sid: r.id, at }));
        ok++;
      } catch (e) { if (byIp.size === 1) throw e; }
    }
    if (!ok) throw new Error("Los equipos no respondieron");
    await loadSchedules().catch(() => {});
    const d = describeSpec(spec);
    return { msg: `${on ? "Se prende" : "Se apaga"} ${d.once ? "a las " + d.time : d.days + " a las " + d.time}` };
  }

  // u: { key } (una de schedList) o { ip, sid }; enable: true/false para pausar en vez de borrar
  async function delSchedule(u) {
    const g = u.key ? schedList.find((x) => x.key === u.key) : { parts: [{ ip: u.ip, sid: u.sid }] };
    if (!g) throw new Error("Esa programación ya no existe");
    for (const p of g.parts) {
      if (typeof u.enable === "boolean") await rpc(p.ip, "Schedule.Update", { id: p.sid, enable: u.enable });
      else await rpc(p.ip, "Schedule.Delete", { id: p.sid });
    }
    saveOnce(onceList().filter((o) => !g.parts.some((p) => p.ip === o.ip && p.sid === o.sid)));
    await loadSchedules().catch(() => {});
    return { msg: typeof u.enable === "boolean" ? (u.enable ? "Programación activada" : "Programación en pausa") : "Programación borrada" };
  }

  // ---------- Habitaciones (roomsview.js) con los aparatos de la tablet ----------
  // Mismo estado, candados y reglas que el plano: la orden va directo a los aparatos.
  let energyCache = null;
  function roomsAdapter() {
    const fmt = (x) => Number(x || 0).toFixed(2).replace(".", ",");
    return {
      devices: () => bulbs,
      roomOf: (d) => roomOf(d),
      locks,
      // Si todas fallan, apply() lanza el error de siempre; si fallan algunas, se dice cuántas.
      // settled: los datos ya quedaron como están (las que fallaron volvieron atrás).
      send: async (cmd) => {
        const r = await apply(cmd);
        const msg = r && r.failed ? DS.partialMessage(r.count + r.failed, r.failed) : "";
        return { settled: true, msg: msg ? msg + " Las que no respondieron quedaron como estaban." : "" };
      },
      retryLabel: "Reintentar",
      // Aquí sí se consulta directo al aparato
      retry: async (id) => {
        const b = bulbs.find((x) => x.id === id) || {};
        const name = b.name || (isPlug(b) ? "El enchufe" : "La luz");
        const ok = await retry(id);
        return ok ? { ok, msg: `${name} volvió a responder.` } : { ok, msg: `${name} sigue sin responder. Revisa el interruptor de pared o el Wi-Fi.` };
      },
      note: (d) => (energyCache && energyCache.bulbs && energyCache.bulbs[d.id] ? `${fmt(energyCache.bulbs[d.id].kr)} kr este mes` : ""),
      subscribe: (fn) => { listeners.push(fn); },
    };
  }

  // ---------- hoja «Luces» ----------
  function open() {
    const h = N.h;
    const status = h("p", { class: "sheet-sub lights-state" }, bulbs.length ? "" : "Buscando luces en la red…");
    const box = h("div", { class: "lights-rooms" });
    const use = h("div", { class: "lights-energy" });
    const fmt = (x, d) => Number(x || 0).toFixed(d).replace(".", ",");
    function drawUse() {
      if (!use.isConnected && use.dataset.drawn) return false;
      use.dataset.drawn = "1";
      const w = watts(), energy = energyCache;
      const cell = (k, v, sub) => h("div", {}, h("small", {}, k), h("b", {}, v), ...(sub ? [h("small", {}, sub)] : []));
      use.replaceChildren(
        cell("Ahora", `${fmt(w, 0)} W`, plugsOnly().length ? "luces y enchufes" : "en vivo"),
        cell("Hoy", energy ? `${fmt(energy.today.kr, 2)} kr` : "—", energy ? `${fmt(energy.today.kwh, 2)} kWh` : "midiendo…"),
        cell("Este mes", energy ? `${fmt(energy.month.kr, 2)} kr` : "—", energy ? `${fmt(energy.month.kwh, 2)} kWh` : ""),
        ...(energy && energy.prev ? [cell("Mes pasado", `${fmt(energy.prev.kr, 2)} kr`, `${fmt(energy.prev.kwh, 2)} kWh`)] : []));
    }
    N.api("/api/lights").then((r) => { energyCache = r.energy || null; redraw(); }).catch(() => {});
    const tools = h("div", { class: "sheet-tools lights-foot" },
      h("button", { class: "btn ghost", type: "button", onclick: openUsage }, "Consumo"),
      hasRpc() ? h("button", { class: "btn ghost", type: "button", onclick: () => openSchedules() }, "Programar") : null,
      h("button", { class: "btn ghost", type: "button", onclick: openSetup }, plugsOnly().length ? "Nombrar" : "Nombrar ampolletas"),
      window.NexusHome.openHouse ? h("button", { class: "btn ghost", type: "button", onclick: () => window.NexusHome.openHouse() }, "Ver en el plano") : null,
      h("button", { class: "btn ghost", type: "button", onclick: () => { status.textContent = "Buscando luces en la red…"; scan().then(() => { status.textContent = `Encontré ${bulbs.length} luces.`; }).catch((e) => { status.textContent = e.message; }); } }, "Buscar de nuevo"));
    listeners.push(drawUse);
    lockAll();
    drawUse();
    window.NexusHome.openSheet(plugsOnly().length ? "Luces y enchufes" : "Luces", tools, status, use, box, ticks());
    window.NexusRooms.mount(box, roomsAdapter(), { empty: "Todavía no hay luces. Se buscan solas en la red." });
    // Consumo y estado en vivo: mientras la hoja está abierta se lee cada 5 s
    const live = setInterval(() => { if (!box.isConnected) return clearInterval(live); poll().catch(() => {}); }, 5000);
    if (!bulbs.length) scan().then(() => { status.textContent = bulbs.length ? "" : "No encontré luces. ¿Están conectadas al Wi-Fi?"; }).catch((e) => { status.textContent = e.message; });
    else poll();
  }

  // Gráfico interactivo del consumo (por hora y por día, por equipo)
  async function openUsage() {
    const box = N.h("div", { style: "font-size:1.7rem" }, N.h("p", { class: "sheet-sub" }, "Cargando el consumo…"));
    window.NexusHome.openSheet("Consumo de luces y enchufes", box,
      N.h("div", { class: "sheet-foot" }, N.h("button", { class: "btn ghost", type: "button", onclick: open }, "‹ Volver a las luces")));
    try {
      const chart = window.NexusUsageChart || await window.NexusLazy.load("usage");
      if (box.isConnected) chart.mount(box, () => N.api("/api/lights/history"));
    } catch (e) { box.replaceChildren(N.h("p", { class: "empty" }, e.message)); }
  }

  // Nombrar: cada ampolleta parpadea para saber cuál es; las del mismo lugar llevan el mismo nombre
  function openSetup() {
    const h = N.h;
    const rooms = [...new Set(["Cocina", "Salón", "Dormitorio 1", "Dormitorio 2", "Comedor", "Pasillo", ...bulbs.map((b) => b.name).filter(Boolean)])];
    const dl = h("datalist", { id: "lightRooms" }, ...rooms.map((r) => h("option", { value: r })));
    const status = h("p", { class: "sheet-sub" }, plugsOnly().length
      ? "Toca «Parpadear» para ver cuál ampolleta es. Los enchufes apagados se prenden 2 s; los encendidos muestran cuánto consumen. Las luces con el mismo nombre se prenden juntas."
      : "Toca «Parpadear» para ver cuál es y escribe dónde está. Las que tengan el mismo nombre se prenden juntas.");
    const rows = bulbs.map((b, i) => {
      const input = h("input", { class: "ed-input", type: "text", maxlength: "40", value: b.name || "", placeholder: isPlug(b) ? "Por ejemplo: Enchufe salón" : "Por ejemplo: Cocina", list: "lightRooms", "aria-label": "Nombre del equipo " + (i + 1) });
      const blink = h("button", { class: "btn", type: "button" }, "Parpadear");
      // Un enchufe encendido no se apaga para «probar» (puede ser el computador o el refrigerador):
      // se reconoce por lo que consume; uno apagado se prende 2 s y se ve su luz
      if (isPlug(b)) { blink.textContent = on2(b) ? `${Math.round(b.power || 0)} W` : "Prender 2 s"; if (on2(b)) blink.disabled = true; }
      blink.addEventListener("click", async () => {
        blink.disabled = true;
        try {
          if (isPlug(b)) { if (!on2(b)) { await setDev(b, { on: true }); await new Promise((r) => setTimeout(r, 2000)); await setDev(b, { on: false }); } }
          else await cmd(b.ip, "identify", "");
        } catch (e) { status.textContent = e.message; }
        blink.disabled = false;
      });
      const ok = h("button", { class: "btn primary", type: "button" }, "Guardar");
      ok.addEventListener("click", async () => {
        ok.disabled = true;
        try { await rename(b, input.value); ok.textContent = "Guardado"; setTimeout(() => { ok.textContent = "Guardar"; }, 1500); }
        catch (e) { status.textContent = e.message; }
        ok.disabled = false;
      });
      return h("div", { class: "light-setup" }, h("span", { class: "light-num" }, String(i + 1)), blink, input, ok);
    });
    window.NexusHome.openSheet("Nombrar ampolletas", status, dl, h("div", { class: "lights-list" }, ...rows),
      h("button", { class: "btn ghost", type: "button", onclick: open }, "‹ Volver a las luces"));
  }

  const on2 = (b) => b.on && !b.off;

  // ---------- candados: evitan cambios sin querer al revisar o deslizar ----------
  // Uno por habitación y otro para los enchufes. Todo parte bloqueado; cada candado se
  // vuelve a cerrar solo tras 30 s sin tocar nada en esa zona.
  const PLUGS = DS.PLUGS;
  // Un color por lugar (el mismo en el plano, Habitaciones y el celular): devstate.js
  const PLUG_COLOR = DS.PLUG_COLOR;
  const zoneColor = DS.zoneColor;
  const groupKey = DS.roomKey;
  // Sector de cada aparato: el mismo cálculo en el plano, Habitaciones y el celular (devstate.js)
  const keyOf = (b) => DS.sectorOf(b, roomOf);
  const locks = DS.SectorLocks({ ttl: 30000 });
  const lockWatch = [];
  // Avisa a un elemento cuando cambia un candado; se olvida cuando ya no está en pantalla
  function watchLock(el, fn) {
    const born = Date.now();
    for (let i = lockWatch.length - 1; i >= 0; i--) if (lockWatch[i].gone()) lockWatch.splice(i, 1);
    lockWatch.push({ gone: () => !el.isConnected && Date.now() - born > 3000, fn });
    fn();
  }
  function fireLocks() { for (let i = lockWatch.length - 1; i >= 0; i--) { const w = lockWatch[i]; if (w.gone()) lockWatch.splice(i, 1); else w.fn(); } }
  locks.subscribe(fireLocks);
  const isLocked = (k) => locks.isLocked(k);
  const lockAll = () => locks.lockAll();
  // ---------- hoja «Programar» ----------
  function openSchedules() {
    const h = N.h;
    const status = h("p", { class: "sheet-sub" }, "Cada luz o enchufe guarda su programación y la cumple aunque la tablet esté apagada.");
    const list = h("div", { class: "lights-list sched-list" });
    const opts = [];
    for (const g of groups()) {
      if (g.name !== "Sin nombre") opts.push({ v: "r:" + g.name, t: (g.bulbs.length > 1 ? "Luces de " : "Luz de ") + g.name });
      if (g.bulbs.length > 1) for (const b of g.bulbs) opts.push({ v: "i:" + b.id, t: "· " + (b.name || "sin nombre") });
    }
    for (const b of plugsOnly()) opts.push({ v: "p:" + b.id, t: "Enchufe: " + (b.name || "sin nombre") });
    const what = h("select", { class: "ed-input", "aria-label": "Qué" }, ...opts.map((o) => h("option", { value: o.v }, o.t)));
    const act = h("select", { class: "ed-input", "aria-label": "Acción" }, h("option", { value: "on" }, "Prender"), h("option", { value: "off" }, "Apagar"));
    const time = h("input", { class: "ed-input", type: "time", value: "20:00", "aria-label": "Hora" });
    const days = h("select", { class: "ed-input", "aria-label": "Días" },
      h("option", { value: "daily" }, "Todos los días"), h("option", { value: "weekdays" }, "Lunes a viernes"),
      h("option", { value: "weekend" }, "Sábado y domingo"), h("option", { value: "once" }, "Solo una vez"));
    const add = h("button", { class: "btn primary", type: "button" }, "Agregar");
    add.addEventListener("click", async () => {
      const [k, v] = [what.value.slice(0, 1), what.value.slice(2)];
      add.disabled = true; status.textContent = "Guardando en el equipo…";
      try {
        const r = await addSchedule({ target: v, kind: k === "p" ? "plug" : k === "r" ? "light" : undefined, on: act.value === "on", time: time.value, days: days.value });
        status.textContent = r.msg + ".";
      } catch (e) { status.textContent = e.message; }
      add.disabled = false;
    });
    function draw() {
      list.replaceChildren(...(schedList.length ? schedList.map((g) => {
        const sw = h("button", { class: "btn", type: "button" }, g.enable ? "Pausar" : "Activar");
        sw.addEventListener("click", () => delSchedule({ key: g.key, enable: !g.enable }).then((r) => { status.textContent = r.msg + "."; }).catch((e) => { status.textContent = e.message; }));
        const del = h("button", { class: "btn ghost", type: "button" }, "Borrar");
        del.addEventListener("click", () => {
          if (del.dataset.sure !== "1") { del.dataset.sure = "1"; del.textContent = "¿Borrar?"; return; }
          delSchedule({ key: g.key }).then((r) => { status.textContent = r.msg + "."; }).catch((e) => { status.textContent = e.message; });
        });
        return h("div", { class: "light-row sched" + (g.enable ? "" : " paused") },
          h("div", { class: "light-head" },
            h("span", { class: "ic", html: N.ICON.clock }),
            h("div", { class: "light-name" }, h("b", {}, `${g.time} · ${g.on === false ? "Apagar" : "Prender"} ${g.label}`),
              h("small", {}, (g.once ? "Solo una vez" : g.days.charAt(0).toUpperCase() + g.days.slice(1)) + (g.enable ? "" : " · en pausa"))),
            sw, del));
      }) : [h("p", { class: "sheet-sub" }, "Todavía no hay programaciones.")]));
    }
    listeners.push(() => { if (!list.isConnected) return false; draw(); });
    draw();
    window.NexusHome.openSheet("Programar", status,
      h("div", { class: "sched-form" }, what, act, time, days, add), list,
      h("button", { class: "btn ghost", type: "button", onclick: open }, "‹ Volver a las luces"));
    loadSchedules().catch((e) => { status.textContent = e.message; });
  }

  // ---------- luces en el plano de la casa ----------
  // Cada ampolleta va donde se dejó a mano (plan.marks[id]); si no, dentro de la habitación con su
  // mismo nombre; y si no, en la franja «Sin ubicar» bajo el plano (plangeom.js hace los cálculos).
  const SVGNS = "http://www.w3.org/2000/svg";
  function sv(tag, attrs, text) {
    const e = document.createElementNS(SVGNS, tag);
    for (const [k, v] of Object.entries(attrs || {})) e.setAttribute(k, v);
    if (text != null) e.textContent = text;
    return e;
  }

  // Posiciones de presentación: la marca manual manda (nunca se mueve); sin marca, dentro de la
  // habitación con su mismo nombre, en una grilla; si no, a «Sin ubicar» (franja bajo el plano,
  // fuera del dibujo: no lo achica). Solo el nombre exacto (como antes): así una luz devuelta a
  // «Sin ubicar» se queda ahí.
  function layout(plan) {
    const G = window.NexusPlanGeom, marks = plan.marks || {}, rooms = plan.rooms || [];
    const pos = new Map(), byRoom = new Map(), tray = [];
    const roomFor = (b) => rooms.find((x) => b.name && fold(x.name) === fold(b.name));
    for (const b of bulbs) {
      const m = marks[b.id];
      if (m && Number.isFinite(Number(m.x)) && Number.isFinite(Number(m.y))) { pos.set(b.id, { x: Number(m.x), y: Number(m.y), manual: true }); continue; }
      const r = roomFor(b);
      if (r) { if (!byRoom.has(r)) byRoom.set(r, []); byRoom.get(r).push(b); } else tray.push(b);
    }
    for (const [r, bs] of byRoom) G.autoLayout(r, bs.length, G.roomChrome(r)).forEach((p, i) => pos.set(bs[i].id, p));
    return { pos, tray };
  }

  // Candado dibujado dentro del plano (mismo trazo que el ícono de la app, en 24×24)
  function lockGlyph(shut) {
    const g = sv("svg", { x: -1.7, y: -1.75, width: 3.4, height: 3.4, viewBox: "0 0 24 24", class: "lock-glyph", "aria-hidden": "true" });
    g.append(sv("rect", { x: 5.5, y: 10.5, width: 13, height: 10, rx: 2 }),
      sv("path", { d: shut ? "M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" : "M8.5 10.5V8a3.5 3.5 0 0 1 6.8-1.2" }));
    return g;
  }
  const HOLD_MS = 600;

  // Vista del plano con las luces. onSave(plan) guarda las posiciones.
  // Sin fila de candados: cada habitación lleva el suyo. Mantener presionado (~0,6 s) la habitación,
  // su candado o una luz desbloquea solo ese sector 30 s; usarlo renueva el plazo.
  // opts.toolbar: dónde poner el aviso y los botones del plano (en Casa, el encabezado de la hoja,
  // para que no le quiten alto al dibujo). Sin eso van arriba del plano, como antes.
  function planView(plan, onSave, opts) {
    const h = N.h, toolbar = opts && opts.toolbar;
    savePlan(plan);
    let edit = false, holding = false, tempHint = 0, stage = null, trayBox = null;
    let stageRo = null, stageRoEl = null, lastDrawKey = null; // un solo ResizeObserver reusado
    // Ancho/alto del espacio del plano a la derecha del resumen (se mide al dibujar; de entrada, el
    // de la hoja Casa en la tablet)
    let gridAspect = 1.48;
    const wrap = h("div", { class: "plan-wrap" });
    const hint = h("p", { class: "sheet-sub plan-hint", "aria-live": "polite" });
    const note = h("div", { class: "plan-note", role: "status", "aria-live": "polite", hidden: true });
    const editBtn = h("button", { class: "btn ghost", type: "button" });
    // Al entrar a «Ubicar luces» se congelan las baldosas visibles (las habitaciones con aparatos):
    // si se mueve el último aparato de una, su baldosa no desaparece mientras se sigue ubicando.
    // Al salir, una habitación que quedó sin aparatos deja de mostrarse.
    let editRooms = null, curGrid = null;
    editBtn.addEventListener("click", () => {
      edit = !edit; note.hidden = true; namesOpen = false;
      editRooms = edit ? new Set(window.NexusPlanGeom.withDevices(plan, [...layout(plan).pos.values()]).rooms) : null;
      draw(true);
    });
    const say = (msg) => { hint.textContent = msg; tempHint = Date.now() + 5000; };
    const sectorName = (k) => k === PLUGS ? "Los enchufes" : ((plan.rooms || []).find((r) => groupKey(r.name) === k) || {}).name || "Ese sector";
    const unlockSector = (k) => {
      locks.unlock(k);
      if (navigator.vibrate) { try { navigator.vibrate(15); } catch { /* */ } }
      say(`${sectorName(k)}: desbloqueado 30 s. Toca una luz para prenderla o apagarla.`);
    };
    const lockedMsg = (k) => `${sectorName(k)} ${k === PLUGS ? "están bloqueados" : "está bloqueado"}. ${k === PLUGS ? "Mantén presionado un enchufe" : "Mantén presionada la habitación, su candado o una luz"} para desbloquear.`;
    const progress = (el) => (on) => { holding = on; el.classList.toggle("holding", on); };

    // Aviso de aparato sin conexión, con reintento
    function showOffline(b) {
      const name = b.name || (isPlug(b) ? "El enchufe" : "La luz");
      const msg = h("span", {}, DS.offlineMessage(name));
      const again = h("button", { class: "btn", type: "button" }, "Reintentar");
      const close = h("button", { class: "btn ghost", type: "button", "aria-label": "Cerrar aviso" }, "Cerrar");
      again.addEventListener("click", async () => {
        again.disabled = true; again.textContent = "Comprobando…";
        const ok = await retry(b.id).catch(() => false);
        again.disabled = false; again.textContent = "Reintentar";
        msg.textContent = ok ? `${name} volvió a responder.` : `${name} sigue sin responder. Revisa el interruptor de pared o el Wi-Fi.`;
        if (ok) setTimeout(() => { note.hidden = true; }, 2500);
      });
      close.addEventListener("click", () => { note.hidden = true; });
      note.replaceChildren(h("span", { class: "plan-note-dot", "aria-hidden": "true" }), msg, again, close);
      note.hidden = false;
      again.focus({ preventScroll: true });
    }

    function paintHint() {
      if (Date.now() < tempHint) return;
      const open = locks.openKeys().map(sectorName);
      hint.textContent = !bulbs.length ? "Todavía no hay luces. Se buscan solas en la red." :
        edit ? "Arrastra cada luz a su lugar; tócala para que parpadee. Si no tiene nombre, toma el de la habitación." :
          open.length ? `Desbloqueado: ${open.join(", ")}. Se bloquea solo tras 30 s sin usarlo.` :
            "Mantén presionada una habitación, su candado o una luz para desbloquear ese sector 30 s.";
    }

    // Etiqueta corta: solo lo que distingue al aparato en su habitación («2» en «Cocina 2»);
    // a un enchufe no se le repite «Enchufe» (el color y la forma ya lo dicen). Solo presentación.
    function shortLabel(b, i, room) {
      if (edit || !b.name) return String(i + 1);
      const n = window.NexusPlanGeom.plainName(b.name, isPlug(b));
      return room && fold(n).startsWith(fold(room.name)) ? n.slice(room.name.length).trim() : n;
    }

    // Nombre en una o dos líneas centradas (la segunda bajo la primera)
    function nameText(lines, x, y) {
      const t = sv("text", { x, y, class: "lamp-name" });
      lines.forEach((l, j) => t.append(sv("tspan", j ? { x, dy: (window.NexusPlanGeom.NAME * 1.15).toFixed(2) } : { x }, l)));
      return t;
    }

    // «Sin conexión» en una o dos líneas («Sin» / «conexión»), siempre visible
    function stateText(lines, x, y) {
      const t = sv("text", { x, y, class: "lamp-state" });
      lines.forEach((l, j) => t.append(sv("tspan", j ? { x, dy: (window.NexusPlanGeom.STATE * 1.15).toFixed(2) } : { x }, l)));
      return t;
    }

    // Resumen al lado del plano, en la franja que deja libre un plano alto o en L (sin achicarlo):
    // cuántos responden, cuáles no y una leyenda. Tocar un aparato sin conexión abre el mismo aviso
    // con «Reintentar» que tocarlo en el plano: no manda órdenes ni se salta candados.
    // grid: el plano en baldosas; el resumen va siempre (tiene su franja) y, si el espacio que queda
    // cambia de forma, las baldosas se vuelven a repartir.
    function sideSummary(st, vb, pos, dp, isGrid, tray, names) {
      const G = window.NexusPlanGeom;
      const side = h("aside", { class: "plan-side" + (edit ? " editing" : ""), "aria-label": edit ? "Ubicar luces" : "Resumen de aparatos" });
      const fill = () => {
        if (edit) {
          // Al ubicar: resumen compacto, los nombres (si se abrieron) y «Sin ubicar»
          side.replaceChildren(h("p", { class: "side-count" }, "Arrastra cada luz a su lugar. Tócala para que parpadee."), names || "", tray || "");
          return;
        }
        const all = bulbs.filter((b) => pos.has(b.id));
        const off = all.filter((b) => DS.view(b).connectivity === "offline");
        const ok = all.length - off.length;
        const rows = [h("p", { class: "side-count" + (off.length ? " bad" : "") }, off.length ? `${ok} conectados · ${off.length} sin conexión` : "Todo conectado")];
        if (off.length) {
          const byRoom = new Map();
          for (const b of off) { const r = roomAt(dp, pos.get(b.id).x, pos.get(b.id).y); const k2 = r ? r.name : "Sin habitación"; if (!byRoom.has(k2)) byRoom.set(k2, []); byRoom.get(k2).push(b); }
          const ul = h("ul", { class: "side-off" });
          for (const [room, list] of [...byRoom.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
            const li = h("li", {}, h("span", { class: "side-room" }, room));
            for (const b of list) li.append(h("button", { class: "side-dev", type: "button", onclick: () => showOffline(b) }, b.name || (isPlug(b) ? "Enchufe" : "Luz")));
            ul.append(li);
          }
          rows.push(ul);
        }
        if (tray) rows.push(tray);
        rows.push(h("ul", { class: "side-legend", "aria-label": "Leyenda" },
          h("li", {}, h("i", { class: "lg-ok" }), "Responde"), h("li", {}, h("i", { class: "lg-off" }), "Sin conexión"),
          h("li", { html: N.ICON.lock }, h("span", {}, "Mantén presionado para desbloquear"))));
        side.replaceChildren(...rows);
      };
      const place = () => {
        const r = st.getBoundingClientRect();
        const d = isGrid ? (r.width >= 640 ? { show: true, width: Math.round(Math.min(300, Math.max(210, r.width * 0.22))) } : { show: false, width: 0 })
          : G.sidePanel({ w: r.width, h: r.height }, vb, { minW: 210, maxW: 300, gap: 16 });
        st.classList.toggle("with-side", d.show);
        st.style.setProperty("--side-w", d.show ? d.width + "px" : "0px");
        if (d.show && !side.isConnected) { fill(); st.prepend(side); } else if (!d.show && side.isConnected) side.remove();
        // Hoja angosta: sin franja, «Sin ubicar» y «Nombres» vuelven debajo/arriba del plano
        if (!d.show) { if (names && !names.isConnected) st.before(names); if (tray && !tray.isConnected) st.after(tray); }
        if (isGrid && r.width > 50 && r.height > 50) {
          const a = (r.width - (d.show ? d.width + 16 : 0)) / r.height;
          if (Math.abs(a - gridAspect) / gridAspect > 0.04) { gridAspect = a; if (st.isConnected) requestAnimationFrame(() => { if (st.isConnected && !edit) draw(); }); }
        }
      };
      if (window.ResizeObserver) {
        if (!stageRo) stageRo = new ResizeObserver(() => { if (!wrap.isConnected) { stageRo.disconnect(); stageRoEl = null; return; } if (stageRo.place) stageRo.place(); });
        if (stageRoEl && stageRoEl !== st) stageRo.unobserve(stageRoEl);
        stageRoEl = st; stageRo.place = place; stageRo.observe(st);
      }
      requestAnimationFrame(place);
    }

    function draw(force) {
      // Sin cambios visibles (solo W/lastSeenAt/energía) no se rehace el SVG ni las etiquetas
      const TK = window.NexusTablet;
      if (TK && !force && !holding) {
        const key = TK.planKey(bulbs, { marks: plan.marks || {}, rooms: plan.rooms || [] }, locks.openKeys(), edit, namesOpen)
          + "|" + Math.round(gridAspect * 100);
        if (key === lastDrawKey && stage && stage.isConnected) { paintHint(); return; }
        lastDrawKey = key;
      }
      const G = window.NexusPlanGeom;
      const { pos: realPos, tray } = layout(plan);
      // Las habitaciones con aparatos en baldosas iguales que llenan el espacio a la derecha del
      // resumen, al mirar y al ubicar (mismo plano, mismo tamaño). Un recinto sin aparatos (un baño o
      // recibidor) no aparece. Al ubicar, lo soltado se convierte a coordenadas del plano guardado.
      const shown = edit && editRooms ? { ...plan, rooms: (plan.rooms || []).filter((r) => editRooms.has(r)) } : G.withDevices(plan, [...realPos.values()]);
      const arr = (shown.rooms || []).length ? G.grid(shown, gridAspect) : null;
      curGrid = arr;
      const dp = arr ? arr.plan : plan;
      const pos = arr ? new Map([...realPos].map(([id, p]) => [id, arr.point(p)])) : realPos;
      const vb = arr ? { x: 0, y: 0, w: dp.width, h: dp.height } : G.viewBox(dp, [...pos.values()]);
      const svg = sv("svg", { viewBox: G.viewBoxAttr(vb), preserveAspectRatio: "xMidYMid meet", class: "plan" + (edit ? " editing" : ""), role: "group", "aria-label": "Plano de la casa con las luces" });
      // Al ubicar luces el dedo arrastra la luz, no desplaza la hoja (si no, Android cancela el arrastre)
      svg.addEventListener("touchstart", (e) => { if (edit && e.target.closest && e.target.closest(".lamp")) e.preventDefault(); }, { passive: false });
      svg.addEventListener("touchmove", (e) => { if (edit) e.preventDefault(); }, { passive: false });
      for (const r of dp.rooms || []) {
        const col = zoneColor(r.name), k = groupKey(r.name), shut = isLocked(k), chrome = G.roomChrome(r);
        const rg = sv("g", { class: "room-g " + (shut ? "locked" : "open"), style: "--zc:" + col });
        rg.append(sv("rect", { x: r.x, y: r.y, width: r.w, height: r.h, rx: 0.8, class: "room", style: `fill:${col}${shut ? "1a" : "33"};stroke:${col}` }),
          sv("text", { x: r.x + 1.6, y: r.y + 3.4, class: "room-name", style: `fill:${col}` }, r.name));
        const hasLights = lightsOnly().some((b) => roomOf(b) === r.name);
        if (!edit && hasLights) {
          // Candado dentro de la habitación: arriba a la derecha (abajo si la habitación es angosta)
          const lk = sv("g", { class: "room-lock", transform: `translate(${chrome.lock.x} ${chrome.lock.y})`, role: "button", tabindex: "0",
            "aria-label": `${r.name}: ${shut ? "bloqueado. Mantén presionado o pulsa L para desbloquear 30 segundos" : "desbloqueado. Toca para bloquear"}` });
          lk.append(sv("circle", { r: 3.6, class: "hit" }), sv("circle", { r: 2.5, class: "lock-bg" }), sv("circle", { r: 2.5, class: "hold-ring", pathLength: 100 }), lockGlyph(shut));
          DS.pressable(lk, { ms: HOLD_MS, enabled: () => !edit, onProgress: progress(lk), onHold: () => unlockSector(k),
            onTap: (e) => { if (!isLocked(k)) { locks.lock(k); say(`${r.name}: bloqueado.`); } else if (e.type === "keydown") unlockSector(k); else say(lockedMsg(k)); } });
          // La habitación entera también se puede mantener presionada
          DS.pressable(rg, { ms: HOLD_MS, enabled: () => !edit, onProgress: progress(lk), onHold: () => unlockSector(k),
            onTap: () => { if (isLocked(k)) say(lockedMsg(k)); else { locks.touch(k); say(`${r.name}: desbloqueado. Toca una luz.`); } } });
          rg.append(lk);
        }
        svg.append(rg);
      }
      // Nombre y estado sin encimarse ni salirse de su habitación (regla en plangeom.js).
      // «Sin conexión» / «Comprobando…» entran al cálculo y nunca se ocultan.
      const items = [];
      bulbs.forEach((b, i) => {
        const p = pos.get(b.id);
        if (!p) return;
        const room = roomAt(dp, p.x, p.y), v = DS.view(b);
        const state = !edit && (v.connectivity === "offline" || v.connectivity === "checking") ? v.text : "";
        items.push({ b, i, p, room, id: b.id, x: p.x, y: p.y, text: shortLabel(b, i, room), state, area: G.roomArea(room) });
      });
      const where = G.labelLayout(items, { obstacles: edit && !arr ? [] : G.roomObstacles(dp.rooms), bounds: vb });
      for (const it of items) {
        const { b, i, p, room } = it;
        const v = DS.view(b);
        const k = keyOf(b), shut = isLocked(k), at = where.get(b.id) || { pos: "below", dx: 0, dy: 5.4, lines: [it.text], state: null }, lbl = at.pos;
        const g = sv("g", { class: "lamp " + v.cls + (isPlug(b) ? " plug" : "") + (v.isOn && v.canControl ? " on" : "") + (v.connectivity === "offline" ? " off" : "") + (shut ? " locked" : "") + " lbl-" + lbl,
          transform: `translate(${p.x} ${p.y})`, role: "button", tabindex: "0",
          "aria-label": `${b.name || "Ampolleta " + (i + 1)}, ${v.text}${shut && !edit ? ", bloqueado" : ""}`,
          style: "--zc:" + (isPlug(b) ? PLUG_COLOR : zoneColor(room ? room.name : roomOf(b))) });
        // Zona de toque más grande que el dibujo (invisible), para que sea fácil acertarle con el dedo
        // Lo visible pesa menos que antes (punto 1,9 · halo 3,1 · anillo 2,7); la zona de toque no cambia
        g.append(sv("circle", { r: 5.5, class: "hit" }), sv("circle", { r: 3.1, class: "halo" }), sv("circle", { r: 3.7, class: "hold-ring", pathLength: 100 }));
        if (v.connectivity === "offline") g.append(sv("circle", { r: 2.7, class: "off-ring" }));
        g.append(sv("circle", { r: 1.9, class: "dot" }));
        // Insignia de conexión: verde si contesta, roja con «!» si no, gris mientras se comprueba
        if (!edit && v.connectivity !== "unknown") {
          const badge = sv("g", { class: "conn-badge", transform: "translate(1.85 -1.85)", "aria-hidden": "true" });
          badge.append(sv("circle", { r: 0.95 }));
          if (v.connectivity === "offline") badge.append(sv("text", { y: 0.58, class: "conn-mark" }, "!"));
          g.append(badge);
        }
        if (it.text) g.append(nameText(at.lines && at.lines.length ? at.lines : [it.text], at.dx, at.dy));
        // «Sin conexión» siempre a la vista, en el lugar libre que calculó labelLayout
        if (it.state && at.state) g.append(stateText(at.state.lines || [it.state], at.state.dx, at.state.dy));
        attach(g, svg, b);
        DS.pressable(g, { ms: HOLD_MS, enabled: () => !edit, onProgress: progress(g), onHold: () => unlockSector(k),
          onTap: () => tapLamp(b) });
        svg.append(g);
      }
      editBtn.textContent = edit ? "Listo" : "Ubicar luces";
      paintHint();
      // Los enchufes no son una habitación: su candado va junto a las herramientas del plano
      const plugLock = !edit && plugsOnly().length ? (() => {
        const shut = isLocked(PLUGS);
        const btn = h("button", { class: "btn lock-btn zone named plug-lock" + (shut ? "" : " open"), type: "button", style: "--zc:" + PLUG_COLOR,
          "aria-label": shut ? "Enchufes bloqueados. Mantén presionado o pulsa L para desbloquear 30 segundos" : "Enchufes desbloqueados. Toca para bloquear",
          html: N.ICON[shut ? "lock" : "unlock"] });
        btn.append(h("span", {}, "Enchufes"));
        DS.pressable(btn, { ms: HOLD_MS, onProgress: progress(btn), onHold: () => unlockSector(PLUGS),
          onTap: (e) => { if (!isLocked(PLUGS)) { locks.lock(PLUGS); say("Enchufes: bloqueados."); } else if (e.type === "keydown") unlockSector(PLUGS); else say(lockedMsg(PLUGS)); } });
        return btn;
      })() : null;
      stage = h("div", { class: "plan-stage" }, svg);
      trayBox = trayStrip(tray, svg);
      // Con baldosas, «Sin ubicar» y «Nombres» van en la franja lateral (así las baldosas miden lo
      // mismo al mirar y al ubicar); si la hoja es angosta, debajo/arriba del plano como antes.
      const box = edit && namesOpen ? namesForm() : null;
      if (!edit || arr) sideSummary(stage, vb, pos, dp, !!arr, trayBox, box);
      const tools = [hint, plugLock || "", edit ? namesBtn : "", editBtn];
      const below = arr ? [] : [trayBox || ""], above = arr ? [] : [box || ""];
      if (toolbar) { toolbar.replaceChildren(...tools); wrap.replaceChildren(note, ...above, stage, ...below); }
      else wrap.replaceChildren(h("div", { class: "plan-top" }, ...tools), note, ...above, stage, ...below);
    }

    // Renombrar habitaciones (al ubicar luces). Solo cambia el nombre guardado de cada habitación;
    // las luces con nombre automático («Cocina 1») toman el nombre nuevo. Los candados siguen al nombre.
    let namesOpen = false;
    const namesBtn = h("button", { class: "btn ghost", type: "button" }, "Nombres");
    namesBtn.addEventListener("click", () => { namesOpen = !namesOpen; draw(true); });
    function namesForm() {
      const rooms = (plan.rooms || []).filter((r) => !editRooms || editRooms.has(r));
      const others = (plan.rooms || []).filter((r) => !rooms.includes(r)).map((r) => fold(r.name));
      const err = h("p", { class: "names-err", role: "alert" });
      const inputs = rooms.map((r) => h("input", { type: "text", value: r.name, maxlength: "24", autocomplete: "off", "aria-label": "Nombre de " + r.name }));
      const ok = h("button", { class: "btn", type: "submit" }, "Guardar nombres");
      const cancel = h("button", { class: "btn ghost", type: "button" }, "Cancelar");
      cancel.addEventListener("click", () => { namesOpen = false; draw(); });
      const form = h("form", { class: "room-names", "aria-label": "Nombres de las habitaciones" },
        h("div", { class: "names-grid" }, ...rooms.map((r, i) => h("label", {}, h("span", {}, "Habitación " + (i + 1)), inputs[i]))),
        h("div", { class: "names-actions" }, err, cancel, ok));
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        const want = inputs.map((x) => x.value.trim().replace(/\s+/g, " "));
        if (want.some((v) => !v)) { err.textContent = "Cada habitación necesita un nombre."; return; }
        if (new Set(want.map(fold)).size !== want.length) { err.textContent = "Dos habitaciones no pueden llamarse igual."; return; }
        // Un recinto sin aparatos (no se muestra) sigue guardado con su nombre
        if (want.some((v) => others.includes(fold(v)))) { err.textContent = "Ese nombre ya lo usa un recinto sin aparatos del plano guardado. Elige otro."; return; }
        const changes = rooms.map((r, i) => [r.name, want[i]]).filter(([a, b]) => a !== b);
        if (!changes.length) { namesOpen = false; draw(); return; }
        // Luces con nombre automático en las habitaciones que cambian (se miran antes de renombrar)
        const auto = new Set(lightsOnly().filter((b) => changes.some(([old]) => roomOf(b) === old) && isAuto(b.name)).map((b) => b.id));
        const before = rooms.map((r) => r.name);
        ok.disabled = true; ok.textContent = "Guardando…";
        rooms.forEach((r, i) => { r.name = want[i]; });
        try { await onSave(plan); savePlan(plan); }
        catch (er) { rooms.forEach((r, i) => { r.name = before[i]; }); ok.disabled = false; ok.textContent = "Guardar nombres"; err.textContent = "No se pudo guardar: " + er.message; return; }
        namesOpen = false;
        say("Nombres guardados.");
        draw();
        try { await renumber(changes.map(([, n]) => n), auto); }
        catch { say("Nombres guardados. Algunas luces sin conexión conservan su nombre anterior."); }
        draw();
      });
      return form;
    }

    // «Sin ubicar»: franja HTML bajo el plano. En uso normal se tocan como cualquier luz; al ubicar
    // se arrastran al plano, y una luz del plano arrastrada aquí vuelve a «Sin ubicar».
    // Sin aparatos sin ubicar y fuera de edición no ocupa espacio.
    function trayStrip(tray, svg) {
      if (!tray.length && !edit) return null;
      const box = h("div", { class: "plan-tray" + (edit ? " editing" : ""), role: "group", "aria-label": "Sin ubicar" });
      box.append(h("span", { class: "plan-tray-title" }, edit ? (tray.length ? "Sin ubicar: arrástralas al plano" : "Arrastra aquí una luz para dejarla sin ubicar") : "Sin ubicar"));
      for (const b of tray) {
        const i = bulbs.indexOf(b), v = DS.view(b), k = keyOf(b), shut = isLocked(k);
        const chip = h("div", { class: "plan-chip lamp-chip " + v.cls + (isPlug(b) ? " plug" : "") + (v.isOn && v.canControl ? " on" : "") + (shut && !edit ? " locked" : ""),
          role: "button", tabindex: "0", style: "--zc:" + (isPlug(b) ? PLUG_COLOR : zoneColor(roomOf(b))),
          "aria-label": `${b.name || "Ampolleta " + (i + 1)}, ${v.text}${shut && !edit ? ", bloqueado" : ""}${edit ? ". Arrástrala al plano" : ""}` });
        chip.append(h("span", { class: "chip-dot", "aria-hidden": "true" }), h("span", { class: "chip-name" }, edit ? `${i + 1} · ${b.name || "Sin nombre"}` : b.name || String(i + 1)));
        if (!edit && (v.connectivity === "offline" || v.connectivity === "checking")) chip.append(h("span", { class: "chip-state" }, v.text));
        if (edit) dragChip(chip, b, svg);
        else DS.pressable(chip, { ms: HOLD_MS, onProgress: progress(chip), onHold: () => unlockSector(k), onTap: () => tapLamp(b) });
        box.append(chip);
      }
      return box;
    }

    function tapLamp(b) {
      if (edit) return;
      const v = DS.view(b);
      if (v.connectivity === "offline") return showOffline(b);
      const k = keyOf(b);
      if (isLocked(k)) return say(lockedMsg(k));
      locks.touch(k);
      // apply() muestra el cambio al instante y, si la orden falla, vuelve la luz a como estaba
      // (no se cambia b.on aquí: si no, el «antes» que guarda apply ya sería el valor nuevo)
      apply({ target: b.id, on: !b.on }).catch((err) => { say(err.message); draw(); });
    }

    // Pantalla → coordenadas del plano. getScreenCTM ya incluye el viewBox recortado y la escala.
    const toPlan = (svg, x, y) => { const m = svg.getScreenCTM(); const pt = svg.createSVGPoint(); pt.x = x; pt.y = y; return pt.matrixTransform(m.inverse()); };
    const inside = (el, x, y) => { if (!el) return false; const r = el.getBoundingClientRect(); return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom; };

    // Suelta una luz: sobre «Sin ubicar» se quita su marca; sobre el plano se guarda donde quedó.
    // Solo cambia la marca de esa luz (las demás quedan tal cual).
    async function dropAt(b, svg, x, y) {
      plan.marks = plan.marks || {};
      const before = roomOf(b);
      let room = null;
      if (inside(trayBox, x, y)) delete plan.marks[b.id];
      else if (curGrid) {
        // Baldosa → plano guardado. En el pasillo, la franja lateral o fuera: no cambia nada.
        const real = curGrid.unpoint(toPlan(svg, x, y));
        if (!real || !inside(svg, x, y)) return draw();
        plan.marks[b.id] = { x: real.x, y: real.y };
        room = real.room;
      } else if (inside(stage, x, y)) {
        const q = toPlan(svg, x, y);
        // Solo la luz que se soltó; queda dentro del lienzo del plano
        const W = plan.width || 100, H = plan.height || 60, cl = (v, m) => Math.round(Math.min(m, Math.max(0, v)) * 10) / 10;
        plan.marks[b.id] = { x: cl(q.x, W), y: cl(q.y, H) };
        room = roomAt(plan, q.x, q.y);
      } else return draw(); // fuera de los dos: no cambia nada
      try {
        await onSave(plan);
        savePlan(plan);
        // Toma el nombre de la habitación nueva y se renumeran las dos habitaciones
        await renumber([before, room && room.name]);
      } catch (err) { N.toast(err.message); }
      draw();
    }

    function attach(g, svg, b) {
      let start = null, moved = false;
      g.addEventListener("pointerdown", (e) => {
        if (!edit) return;
        e.preventDefault();
        start = toPlan(svg, e.clientX, e.clientY); moved = false;
        g.setPointerCapture(e.pointerId);
      });
      g.addEventListener("pointermove", (e) => {
        if (!edit || !start) return;
        const q = toPlan(svg, e.clientX, e.clientY);
        if (Math.hypot(q.x - start.x, q.y - start.y) > 1.5) moved = true;
        if (moved) g.setAttribute("transform", `translate(${q.x} ${q.y})`);
        if (trayBox) trayBox.classList.toggle("drop", moved && inside(trayBox, e.clientX, e.clientY));
      });
      g.addEventListener("pointerup", (e) => {
        if (!edit || !start) return;
        start = null;
        if (!moved) { cmd(b.ip, "identify", "").catch((err) => N.toast(err.message)); return; }
        dropAt(b, svg, e.clientX, e.clientY);
      });
      g.addEventListener("pointercancel", () => { if (start) { start = null; draw(); } });
    }

    // Arrastrar desde «Sin ubicar» al plano (la ficha sigue al dedo)
    function dragChip(chip, b, svg) {
      let sx = 0, sy = 0, down = false, moved = false, ghost = null;
      const endGhost = () => { if (ghost) { ghost.remove(); ghost = null; } chip.classList.remove("dragging"); chip.style.transform = ""; };
      chip.addEventListener("pointerdown", (e) => {
        if (!edit) return;
        e.preventDefault();
        down = true; moved = false; sx = e.clientX; sy = e.clientY;
        chip.setPointerCapture(e.pointerId);
      });
      chip.addEventListener("pointermove", (e) => {
        if (!down) return;
        const dx = e.clientX - sx, dy = e.clientY - sy;
        if (!moved && Math.hypot(dx, dy) > 8) {
          moved = true; chip.classList.add("dragging");
          const r = chip.getBoundingClientRect();
          ghost = chip.cloneNode(true);
          ghost.classList.add("plan-ghost");
          Object.assign(ghost.style, { position: "fixed", left: r.left + "px", top: r.top + "px", width: r.width + "px", margin: "0", zIndex: "1000", pointerEvents: "none" });
          document.body.append(ghost);
        }
        if (moved && ghost) ghost.style.transform = `translate(${dx}px, ${dy}px)`;
        if (trayBox) trayBox.classList.toggle("drop", moved && inside(trayBox, e.clientX, e.clientY));
      });
      chip.addEventListener("pointerup", (e) => {
        if (!down) return;
        down = false;
        endGhost();
        if (!moved) { cmd(b.ip, "identify", "").catch((err) => N.toast(err.message)); return; }
        dropAt(b, svg, e.clientX, e.clientY);
      });
      chip.addEventListener("pointercancel", () => { if (down) { down = false; endGhost(); draw(); } });
    }

    // No se redibuja mientras el dedo mantiene presionado (se perdería el progreso)
    listeners.push(() => { if (!wrap.isConnected) { if (stageRo) { stageRo.disconnect(); stageRoEl = null; } return false; } if (!edit && !holding) draw(); });
    draw();
    watchLock(wrap, () => { if (!edit && !holding) draw(); });
    // Con el plano abierto el estado se consulta cada 5 s: una luz que vuelve a la red pasa sola a verde
    const live = setInterval(() => { if (!wrap.isConnected) return clearInterval(live); if (!document.hidden) poll().catch(() => {}); }, 5000);
    return wrap;
  }

  function init(ctx) {
    N = ctx;
    if (!bridge()) return;
    // Primera búsqueda al abrir y estado real cada minuto; búsqueda completa cada 30 min
    setTimeout(() => { (bulbs.length ? poll() : scan()).catch(() => {}); }, 8000);
    // En fondo cada 60 s (con Casa/Luces abierta, 5 s); oculto no se consulta y al volver, al momento
    pollTimer = setInterval(() => { if (!document.hidden) poll().catch(() => {}); }, 60 * 1000);
    if (document.addEventListener) document.addEventListener("visibilitychange", () => { if (!document.hidden) poll().catch(() => {}); });
    setInterval(() => { if (!document.hidden) { scan().catch(() => {}); loadPlan(); } }, 30 * 60 * 1000);
    // El plano guardado ya está en caché local: revalidar en reposo, sin bloquear el arranque
    if (window.NexusLazy) window.NexusLazy.idle(loadPlan); else setTimeout(loadPlan, 1500);
  }
  function loadPlan() { N.api("/api/floorplan").then((r) => { if (r && r.plan) { savePlan(r.plan); changed(); } }).catch(() => {}); }

  window.NexusLights = { init, planView, retry, roomsAdapter, lockAll, locks, renumber, roomOf, done, scan, apply, poll, open, openUsage, openSchedules, openSetup, cachedPlan: () => plan, fromVoice, fromPhone, groups, onCount, watts, loadSchedules, schedules: () => schedList.slice(), plugs: plugsOnly, list: () => bulbs.slice(), available: () => !!bridge() };
})();
