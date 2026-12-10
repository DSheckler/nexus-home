// NEXUS Home - luces Shelly de la casa (API local, sin nube ni claves).
// La app de la tablet busca las ampolletas en la red y les habla directo. Cada ampolleta guarda
// su propio nombre (por ejemplo «Cocina 2»). La habitación sale de dónde está en el plano; si no
// está ubicada, del nombre. Las de una misma habitación se controlan juntas o una por una.
// Los celulares mandan las órdenes por el servidor y la tablet las ejecuta.
(function () {
  "use strict";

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
  async function renumber(rooms) {
    if (!plan) return;
    const list = rooms || (plan.rooms || []).map((r) => r.name);
    for (const room of new Set(list.filter(Boolean))) {
      const mine = lightsOnly().filter((b) => roomOf(b) === room && isAuto(b.name));
      const at = (b) => (plan.marks || {})[b.id] || { x: 999, y: 999 };
      mine.sort((a, b) => at(a).y - at(b).y || at(a).x - at(b).x);
      const letters = /\d$/.test(room);
      for (let i = 0; i < mine.length; i++) {
        const want = mine.length === 1 ? room : room + " " + (letters ? String.fromCharCode(65 + i) : i + 1);
        if (mine[i].name !== want) await rename(mine[i], want);
      }
    }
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
        const kept = bulbs.filter((b) => !seen.has(b.id)).map((b) => ({ ...b, off: true }));
        // La búsqueda no trae el contador de energía: se conserva el último leído
        const prev = new Map(bulbs.map((b) => [b.id, b]));
        found.forEach((f) => { const o = prev.get(f.id); if (o && o.energy != null && f.energy == null) f.energy = o.energy; });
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
    const list = targets(c.target, c.kind);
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
    list.forEach((b, i) => { if (res[i].status !== "fulfilled") b.on = before[i]; });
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

  // Estado real de cada una (por si alguien usó el interruptor o la app de Shelly)
  async function poll() {
    if (!bridge() || !bulbs.length || document.hidden) return;
    let lost = false;
    await Promise.all(bulbs.map(async (b) => {
      try {
        const s = await status(b);
        b.on = !!s.output; b.brightness = s.brightness; b.ct = s.ct; b.power = s.apower || 0; if (s.aenergy && s.aenergy.total != null) b.energy = s.aenergy.total; b.off = false;
      } catch { b.off = true; lost = true; }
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

  async function rename(b, name) {
    await cmd(b.ip, "name", name);
    b.name = name.trim();
    save(); changed();
  }

  // Avisa al servidor (para los celulares y la voz) solo si algo cambió
  function report(extra) {
    if (!N || !bridge()) return;
    const list = bulbs.map((b) => ({ id: b.id, kind: b.kind || "light", name: b.name || "", room: roomOf(b), on: !!b.on, brightness: b.brightness || 0, ct: b.ct || 0, power: Math.round(b.power || 0), off: !!b.off }));
    // El consumo cambia a cada rato: si solo cambió eso, se avisa como mucho cada 30 s
    const key = JSON.stringify(list.map((x) => ({ ...x, power: 0 })));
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

  // ---------- hoja «Luces» ----------
  function open() {
    const h = N.h;
    const status = h("p", { class: "sheet-sub lights-state" }, bulbs.length ? "" : "Buscando luces en la red…");
    const box = h("div", { class: "lights-list" });
    const use = h("div", { class: "lights-energy" });
    // Candado de cada habitación y de los enchufes, por separado; «Todo» abre o cierra todos juntos
    const lockHint = h("span", { class: "lock-hint" });
    const allLock = h("button", { class: "btn lock-btn", type: "button", onclick: () => { anyLocked() ? unlockAll() : lockAll(); } });
    const lockBar = h("div", { class: "lock-bar" }, allLock, lockHint);
    const say = (msg) => { lockHint.textContent = msg; lockBar.classList.remove("nudge"); void lockBar.offsetWidth; lockBar.classList.add("nudge"); };
    const paintTop = () => {
      const some = anyLocked();
      allLock.classList.toggle("open", !some);
      allLock.innerHTML = N.ICON[some ? "lock" : "unlock"] + `<span>${some ? "Desbloquear todo" : "Bloquear todo"}</span>`;
      lockHint.textContent = some ? "Cada habitación y los enchufes tienen su candado. Se vuelven a bloquear solos tras 30 s sin tocar nada." : "Todo desbloqueado. Se bloquea solo tras 30 s sin tocar nada.";
    };
    watchLock(lockBar, () => { paintTop(); if (box.isConnected) draw(); });
    // Toque sobre una zona bloqueada: aviso en vez de cambiar
    box.addEventListener("click", (e) => {
      const z = e.target.closest && e.target.closest("[data-lock]");
      if (!z || !e.target.closest("button, input") || e.target.closest(".lock-btn")) return;
      const k = z.dataset.lock;
      if (k === "*") return;
      if (isLocked(k)) { e.preventDefault(); e.stopPropagation(); say(`${z.dataset.lockName} está bloqueado: toca su candado primero.`); }
      else touchLock(k);
    }, true);
    box.addEventListener("input", (e) => { const z = e.target.closest && e.target.closest("[data-lock]"); if (z) touchLock(z.dataset.lock); }, true);
    let touching = 0;
    const onRange = (e) => e.target.closest && e.target.closest('input[type="range"]');
    box.addEventListener("pointerdown", (e) => { if (onRange(e)) touching = Date.now() + 60000; });
    box.addEventListener("pointerup", (e) => { touching = onRange(e) ? Date.now() + 1500 : 0; });
    box.addEventListener("pointercancel", () => { touching = Date.now() + 1500; });
    let energy = null;
    const fmt = (x, d) => Number(x || 0).toFixed(d).replace(".", ",");
    function drawUse() {
      const w = watts();
      const cell = (k, v, sub) => h("div", {}, h("small", {}, k), h("b", {}, v), ...(sub ? [h("small", {}, sub)] : []));
      use.replaceChildren(
        cell("Ahora", `${fmt(w, 0)} W`, plugsOnly().length ? "luces y enchufes" : "en vivo"),
        cell("Hoy", energy ? `${fmt(energy.today.kr, 2)} kr` : "—", energy ? `${fmt(energy.today.kwh, 2)} kWh` : "midiendo…"),
        cell("Este mes", energy ? `${fmt(energy.month.kr, 2)} kr` : "—", energy ? `${fmt(energy.month.kwh, 2)} kWh` : ""),
        ...(energy && energy.prev ? [cell("Mes pasado", `${fmt(energy.prev.kr, 2)} kr`, `${fmt(energy.prev.kwh, 2)} kWh`)] : []));
    }
    N.api("/api/lights").then((r) => { energy = r.energy || null; drawUse(); draw(); }).catch(() => {});
    const act = (c, msg) => async (e) => {
      const el = e && e.currentTarget; if (el) el.disabled = true;
      try { await apply(c); status.textContent = msg || ""; }
      catch (err) { status.textContent = err.message; }
      if (el) el.disabled = false;
    };
    function draw() {
      drawUse();
      const gs = groups();
      // «Prender/Apagar todas» actúa solo en las habitaciones desbloqueadas
      const openGs = gs.filter((g) => !isLocked(groupKey(g.name)));
      const allTo = (v) => async (e) => {
        if (!openGs.length) return say("Desbloquea primero las habitaciones que quieras cambiar.");
        const el = e.currentTarget; el.disabled = true;
        try {
          if (openGs.length === gs.length) await apply({ target: "all", on: v });
          else { openGs.forEach((x) => touchLock(groupKey(x.name))); await Promise.all(openGs.map((g) => g.name === "Sin nombre" ? Promise.all(g.bulbs.map((b) => apply({ target: b.id, on: v }))) : apply({ target: g.name, on: v }))); }
          status.textContent = "";
        } catch (err) { status.textContent = err.message; }
        el.disabled = false;
      };
      const part = openGs.length && openGs.length < gs.length ? ` (${openGs.length})` : "";
      box.replaceChildren(
        h("div", { class: "lights-all" + (openGs.length ? "" : " shut") },
          h("button", { class: "btn primary", type: "button", onclick: allTo(true) }, "Prender todas" + part),
          h("button", { class: "btn", type: "button", onclick: allTo(false) }, "Apagar todas" + part)),
        ...gs.map((g) => {
          const on = g.bulbs.filter((b) => b.on && !b.off).length, n = g.bulbs.length;
          const ref = g.bulbs.find((b) => b.on) || g.bulbs[0];
          const target = g.name === "Sin nombre" ? g.bulbs[0].id : g.name;
          const multiTarget = g.name === "Sin nombre" ? null : g.name;
          const bri = h("input", { type: "range", min: "1", max: "100", value: String(ref.brightness || 100), list: "ticks100", "aria-label": "Brillo " + g.name });
          const ct = h("input", { class: "ct", type: "range", min: "2700", max: "6500", step: "100", value: String(ref.ct || 2700), list: "ticksCt", "aria-label": "Tono " + g.name });
          const briV = h("b", { class: "light-val" }), ctV = h("b", { class: "light-val" });
          const paintV = () => { briV.textContent = bri.value + " %"; ctV.textContent = warmPct(ct.value) + " % cálida"; bri.setAttribute("aria-valuetext", bri.value + " %"); ct.setAttribute("aria-valuetext", warmPct(ct.value) + " % cálida"); };
          bri.addEventListener("input", paintV); ct.addEventListener("input", paintV); paintV();
          // Apagada: la ampolleta no guarda el ajuste, así que los controles esperan a que se prenda
          if (!on) { bri.disabled = true; ct.disabled = true; briV.textContent = "—"; ctV.textContent = "—"; }
          const send = (args) => multiTarget ? apply({ target: multiTarget, ...args }) : Promise.all(g.bulbs.map((b) => apply({ target: b.id, ...args })));
          // Mover el brillo o el tono no prende una luz apagada: solo deja el ajuste listo
          bri.addEventListener("change", () => send({ brightness: Number(bri.value), stay: true }).catch((e) => { status.textContent = e.message; }));
          ct.addEventListener("change", () => send({ ct: Number(ct.value), stay: true }).catch((e) => { status.textContent = e.message; }));
          const k = groupKey(g.name), shut = isLocked(k);
          return h("div", { class: "light-row" + (on ? " on" : "") + (shut ? " locked" : ""), "data-lock": k, "data-lock-name": g.name, style: "--zc:" + zoneColor(g.name) },
            h("div", { class: "light-head" },
              zoneLock(k, g.name),
              h("span", { class: "ic", html: N.ICON.bulb }),
              h("div", { class: "light-name" }, h("b", {}, g.name),
                h("small", {}, (n === 1 ? (on ? `Encendida · ${ref.brightness} %` : (g.bulbs[0].off ? "Sin conexión" : "Apagada")) : `${on} de ${n} encendidas`)
                  + (energy && energy.bulbs ? ` · ${fmt(g.bulbs.reduce((t, b) => t + ((energy.bulbs[b.id] || {}).kr || 0), 0), 2)} kr este mes` : ""))),
              h("button", { class: "btn light-toggle" + (on ? " primary" : ""), type: "button",
                onclick: () => send({ on: !on }).then(() => { status.textContent = ""; }).catch((e) => { status.textContent = e.message; }) }, on ? "Apagar" : "Prender")),
            n > 1 ? h("div", { class: "light-bulbs" }, ...g.bulbs.map((b) => {
              const lbl = fold(b.name).startsWith(fold(g.name)) ? b.name.slice(g.name.length).trim() || b.name : b.name || "?";
              return h("button", { class: "light-chip" + (b.on && !b.off ? " on" : ""), type: "button", title: b.name,
                onclick: () => apply({ target: b.id, on: !b.on }).catch((e) => { status.textContent = e.message; }) }, lbl);
            })) : null,
            h("label", { class: "light-slider" + (on ? "" : " idle") }, h("span", {}, "Brillo"), bri, briV),
            h("label", { class: "light-slider" + (on ? "" : " idle") }, h("span", {}, "Cálida"), ct, h("span", {}, "Fría"), ctV),
            on ? null : h("small", { class: "light-idle" }, "Prende la luz para ajustar el brillo y el tono."));
        }),
        ...(plugsOnly().length ? [h("div", { class: "lights-sub" }, zoneLock(PLUGS, "Enchufes"), h("h3", {}, "Enchufes"))] : []),
        ...plugsOnly().sort((a, b) => (a.name || "").localeCompare(b.name || "", "es", { numeric: true })).map((b) => {
          const on = b.on && !b.off;
          const kr = energy && energy.bulbs && energy.bulbs[b.id] ? ` · ${fmt(energy.bulbs[b.id].kr, 2)} kr este mes` : "";
          return h("div", { class: "light-row plug" + (on ? " on" : "") + (isLocked(PLUGS) ? " locked" : ""), "data-lock": PLUGS, "data-lock-name": "Enchufes", style: "--zc:" + PLUG_COLOR },
            h("div", { class: "light-head" },
              h("span", { class: "ic", html: N.ICON.plug }),
              h("div", { class: "light-name" }, h("b", {}, b.name || "Enchufe sin nombre"),
                h("small", {}, (b.off ? "Sin conexión" : on ? `Encendido · ${fmt(b.power, 0)} W` : "Apagado") + kr)),
              h("button", { class: "btn light-toggle" + (on ? " primary" : ""), type: "button", disabled: b.off,
                onclick: act({ target: b.id, on: !on }) }, on ? "Apagar" : "Prender")));
        }),
      );
    }
    const tools = h("div", { class: "sheet-tools lights-foot" },
      window.NexusUsageChart ? h("button", { class: "btn ghost", type: "button", onclick: openUsage }, "Consumo") : null,
      hasRpc() ? h("button", { class: "btn ghost", type: "button", onclick: () => openSchedules() }, "Programar") : null,
      h("button", { class: "btn ghost", type: "button", onclick: openSetup }, plugsOnly().length ? "Nombrar" : "Nombrar ampolletas"),
      window.NexusHome.openHouse ? h("button", { class: "btn ghost", type: "button", onclick: () => window.NexusHome.openHouse() }, "Ver en el plano") : null,
      h("button", { class: "btn ghost", type: "button", onclick: () => { status.textContent = "Buscando luces en la red…"; scan().then(() => { status.textContent = `Encontré ${bulbs.length} luces.`; }).catch((e) => { status.textContent = e.message; }); } }, "Buscar de nuevo"));
    listeners.push(() => { if (!box.isConnected) return false; if (Date.now() < touching) { drawUse(); return; } draw(); });
    lockAll();
    draw();
    window.NexusHome.openSheet(plugsOnly().length ? "Luces y enchufes" : "Luces", tools, status, use, lockBar, box, ticks());
    // Consumo en vivo: mientras la hoja está abierta se lee cada 5 s
    const live = setInterval(() => { if (!box.isConnected) return clearInterval(live); poll().catch(() => {}); }, 5000);
    if (!bulbs.length) scan().then(() => { status.textContent = bulbs.length ? "" : "No encontré luces. ¿Están conectadas al Wi-Fi?"; }).catch((e) => { status.textContent = e.message; });
    else poll();
  }

  // Gráfico interactivo del consumo (por hora y por día, por equipo)
  function openUsage() {
    const box = N.h("div", { style: "font-size:1.7rem" });
    window.NexusHome.openSheet("Consumo de luces y enchufes", box,
      N.h("div", { class: "sheet-foot" }, N.h("button", { class: "btn ghost", type: "button", onclick: open }, "‹ Volver a las luces")));
    window.NexusUsageChart.mount(box, () => N.api("/api/lights/history"));
  }

  // Nombrar: cada ampolleta parpadea para saber cuál es; las del mismo lugar llevan el mismo nombre
  function openSetup() {
    const h = N.h;
    const rooms = [...new Set(["Cocina", "Salón", "Dormitorio 1", "Dormitorio 2", "Recibidor", "Baño", "Comedor", "Pasillo", ...bulbs.map((b) => b.name).filter(Boolean)])];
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
  const PLUGS = "enchufes";
  // Un color por lugar (el mismo en el plano, su candado y el celular); los enchufes tienen el suyo
  const ZONE_COLORS = { "salon": "#7f8a96", "cocina": "#d9822b", "dormitorio 1": "#4f86e0", "dormitorio 2": "#8e62d0", "recibidor": "#3fa88c", "bano": "#2fa3c7" };
  const SPARE = ["#c75b7a", "#8a9a3b", "#b8873a", "#4fa7a0", "#a06bb5"];
  const PLUG_COLOR = "#e0457b";
  function zoneColor(name) {
    const f = fold(name || "");
    if (ZONE_COLORS[f]) return ZONE_COLORS[f];
    let hsh = 0; for (const ch of f) hsh = (hsh * 31 + ch.charCodeAt(0)) >>> 0;
    return SPARE[hsh % SPARE.length];
  }
  const groupKey = (name) => "room:" + fold(name || "Sin nombre");
  const keyOf = (b) => isPlug(b) ? PLUGS : groupKey(roomOf(b) || (b.name || "").trim() || "Sin nombre");
  const unlocked = new Map(); // zona → temporizador
  const lockWatch = [];
  // Avisa a un elemento cuando cambia un candado; se olvida cuando ya no está en pantalla
  function watchLock(el, fn) {
    const born = Date.now();
    for (let i = lockWatch.length - 1; i >= 0; i--) if (lockWatch[i].gone()) lockWatch.splice(i, 1);
    lockWatch.push({ gone: () => !el.isConnected && Date.now() - born > 3000, fn });
    fn();
  }
  function fireLocks() { for (let i = lockWatch.length - 1; i >= 0; i--) { const w = lockWatch[i]; if (w.gone()) lockWatch.splice(i, 1); else w.fn(); } }
  const isLocked = (k) => !unlocked.has(k);
  const arm = (k) => { clearTimeout(unlocked.get(k)); unlocked.set(k, setTimeout(() => setLock(k, true), 30000)); };
  function setLock(k, shut) {
    if (shut) { clearTimeout(unlocked.get(k)); unlocked.delete(k); } else arm(k);
    fireLocks();
  }
  const touchLock = (k) => { if (unlocked.has(k)) arm(k); };
  const zones = () => [...groups().map((g) => groupKey(g.name)), ...(plugsOnly().length ? [PLUGS] : [])];
  const anyLocked = () => zones().some(isLocked);
  function lockAll() { for (const t of unlocked.values()) clearTimeout(t); unlocked.clear(); fireLocks(); }
  function unlockAll() { for (const k of zones()) arm(k); fireLocks(); }
  // Candado de una zona (botón redondo con el ícono)
  function zoneLock(k, name, withName) {
    const shut = isLocked(k);
    const b = N.h("button", { class: "btn lock-btn zone" + (shut ? "" : " open") + (withName ? " named" : ""), type: "button",
      style: "--zc:" + (k === PLUGS ? PLUG_COLOR : zoneColor(name)),
      "aria-pressed": shut ? "false" : "true", "aria-label": (shut ? "Desbloquear " : "Bloquear ") + name,
      html: N.ICON[shut ? "lock" : "unlock"],
      onclick: (e) => { e.stopPropagation(); setLock(k, !shut); } });
    if (withName) b.append(N.h("span", {}, name));
    return b;
  }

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
  // mismo nombre; y si no, en la fila «Sin ubicar» bajo el plano.
  const SVGNS = "http://www.w3.org/2000/svg";
  function sv(tag, attrs, text) {
    const e = document.createElementNS(SVGNS, tag);
    for (const [k, v] of Object.entries(attrs || {})) e.setAttribute(k, v);
    if (text != null) e.textContent = text;
    return e;
  }

  function layout(plan) {
    const W = plan.width || 100, H = plan.height || 60, marks = plan.marks || {};
    const pos = new Map(), byRoom = new Map(), tray = [];
    for (const b of bulbs) {
      if (marks[b.id]) { pos.set(b.id, { x: marks[b.id].x, y: marks[b.id].y }); continue; }
      const r = (plan.rooms || []).find((x) => b.name && fold(x.name) === fold(b.name));
      if (r) { if (!byRoom.has(r)) byRoom.set(r, []); byRoom.get(r).push(b); } else tray.push(b);
    }
    for (const [r, bs] of byRoom) {
      const cols = Math.ceil(Math.sqrt(bs.length)), rows = Math.ceil(bs.length / cols);
      bs.forEach((b, i) => pos.set(b.id, { x: r.x + r.w * ((i % cols) + 0.5) / cols, y: r.y + 5 + (r.h - 6) * (Math.floor(i / cols) + 0.5) / rows }));
    }
    const perRow = Math.max(1, Math.floor((W - 4) / 10));
    tray.forEach((b, i) => pos.set(b.id, { x: 7 + (i % perRow) * 10, y: H + 9 + Math.floor(i / perRow) * 11, tray: true }));
    const trayH = tray.length ? 6 + Math.ceil(tray.length / perRow) * 11 : 0;
    return { pos, W, H, trayH };
  }

  // Vista del plano con las luces. onSave(plan) guarda las posiciones.
  function planView(plan, onSave) {
    const h = N.h;
    savePlan(plan);
    let edit = false;
    const wrap = h("div", { class: "plan-wrap" });
    const hint = h("p", { class: "sheet-sub plan-hint" });
    const editBtn = h("button", { class: "btn ghost", type: "button" });
    editBtn.addEventListener("click", () => { edit = !edit; draw(); });

    function draw() {
      const { pos, W, H, trayH } = layout(plan);
      const svg = sv("svg", { viewBox: `0 0 ${W} ${H + trayH}`, class: "plan" + (edit ? " editing" : ""), role: "img", "aria-label": "Plano de la casa con las luces" });
      // Al ubicar luces el dedo arrastra la luz, no desplaza la hoja (si no, Android cancela el arrastre)
      svg.addEventListener("touchstart", (e) => { if (edit && e.target.closest && e.target.closest(".lamp")) e.preventDefault(); }, { passive: false });
      svg.addEventListener("touchmove", (e) => { if (edit) e.preventDefault(); }, { passive: false });
      for (const r of plan.rooms || []) {
        const col = zoneColor(r.name);
        svg.append(sv("rect", { x: r.x, y: r.y, width: r.w, height: r.h, rx: 0.8, class: "room", style: `fill:${col}22;stroke:${col}` }));
        svg.append(sv("text", { x: r.x + 1.6, y: r.y + 3.4, class: "room-name", style: `fill:${col}` }, r.name));
      }
      if (trayH) svg.append(sv("text", { x: 2, y: H + 3.6, class: "room-name" }, edit ? "Sin ubicar: arrástralas a su lugar" : "Sin ubicar"));
      bulbs.forEach((b, i) => {
        const p = pos.get(b.id);
        if (!p) return;
        const room = p.tray ? null : roomAt(plan, p.x, p.y);
        // Nombre solo si no es el de la habitación (o el número al ubicarlas)
        // Solo lo que distingue a la ampolleta dentro de su habitación («2» en «Cocina 2»)
        const label = edit ? String(i + 1) : !b.name ? String(i + 1) : room && fold(b.name).startsWith(fold(room.name)) ? b.name.slice(room.name.length).trim() : b.name;
        const g = sv("g", { class: "lamp" + (isPlug(b) ? " plug" : "") + (b.on && !b.off ? " on" : "") + (b.off ? " off" : ""), transform: `translate(${p.x} ${p.y})`, role: "button", tabindex: "0", "aria-label": (b.name || "Ampolleta " + (i + 1)) + (b.on ? ", prendida" : ", apagada"),
          style: "--zc:" + (isPlug(b) ? PLUG_COLOR : zoneColor(room ? room.name : roomOf(b))) });
        // Zona de toque más grande que el dibujo, para que sea fácil acertarle con el dedo
        g.append(sv("circle", { r: 5.5, class: "hit" }), sv("circle", { r: 4.2, class: "halo" }), sv("circle", { r: 2.2, class: "dot" }));
        if (label) g.append(sv("text", { y: 6.4, class: "lamp-name" }, label));
        attach(g, svg, b, p, H);
        svg.append(g);
      });
      editBtn.textContent = edit ? "Listo" : "Ubicar luces";
      hint.textContent = !bulbs.length ? "Todavía no hay luces. Se buscan solas en la red." :
        edit ? "Arrastra cada luz a su lugar; tócala para que parpadee. Si no tiene nombre, toma el de la habitación." :
          anyLocked() ? "Abre el candado de una habitación para prender o apagar sus luces desde el plano." : "Toca una luz para prenderla o apagarla.";
      const locks = edit ? null : h("div", { class: "plan-locks" },
        ...groups().map((g) => zoneLock(groupKey(g.name), g.name, true)),
        ...(plugsOnly().length ? [zoneLock(PLUGS, "Enchufes", true)] : []));
      wrap.replaceChildren(h("div", { class: "plan-top" }, hint, editBtn), locks || "", svg);
    }

    function attach(g, svg, b, p, H) {
      let start = null, moved = false;
      const toPlan = (e) => { const m = svg.getScreenCTM(); const pt = svg.createSVGPoint(); pt.x = e.clientX; pt.y = e.clientY; return pt.matrixTransform(m.inverse()); };
      g.addEventListener("pointerdown", (e) => {
        if (!edit) return;
        e.preventDefault();
        start = toPlan(e); moved = false;
        g.setPointerCapture(e.pointerId);
      });
      g.addEventListener("pointermove", (e) => {
        if (!edit || !start) return;
        const q = toPlan(e);
        if (Math.hypot(q.x - start.x, q.y - start.y) > 1.5) moved = true;
        if (moved) g.setAttribute("transform", `translate(${q.x} ${q.y})`);
      });
      g.addEventListener("pointerup", async (e) => {
        if (!edit || !start) return;
        const q = toPlan(e); start = null;
        if (!moved) { cmd(b.ip, "identify", "").catch((err) => N.toast(err.message)); return; }
        plan.marks = plan.marks || {};
        const before = roomOf(b);
        if (q.y > H) delete plan.marks[b.id]; // de vuelta a «sin ubicar»
        else plan.marks[b.id] = { x: Math.round(q.x * 10) / 10, y: Math.round(q.y * 10) / 10 };
        const room = q.y <= H ? roomAt(plan, q.x, q.y) : null;
        try {
          await onSave(plan);
          savePlan(plan);
          // Toma el nombre de la habitación nueva y se renumeran las dos habitaciones
          await renumber([before, room && room.name]);
        } catch (err) { N.toast(err.message); }
        draw();
      });
      g.addEventListener("click", () => {
        if (edit) return;
        const k = keyOf(b);
        if (isLocked(k)) { N.toast(`${isPlug(b) ? "Los enchufes están bloqueados" : (roomOf(b) || b.name || "Esa luz") + " está bloqueado"}: toca su candado primero`); return; }
        touchLock(k);
        if (b.off) return N.toast("Esa luz no responde");
        b.on = !b.on; draw();
        apply({ target: b.id, on: b.on }).catch((err) => { N.toast(err.message); });
      });
    }

    listeners.push(() => { if (!wrap.isConnected) return false; if (!edit) draw(); });
    lockAll();
    draw();
    watchLock(wrap, () => { if (!edit) draw(); });
    return wrap;
  }

  function init(ctx) {
    N = ctx;
    if (!bridge()) return;
    // Primera búsqueda al abrir y estado real cada minuto; búsqueda completa cada 30 min
    setTimeout(() => { (bulbs.length ? poll() : scan()).catch(() => {}); }, 8000);
    pollTimer = setInterval(() => { poll().catch(() => {}); }, 30 * 1000);
    setInterval(() => { scan().catch(() => {}); loadPlan(); }, 30 * 60 * 1000);
    loadPlan();
  }
  function loadPlan() { N.api("/api/floorplan").then((r) => { if (r && r.plan) { savePlan(r.plan); changed(); } }).catch(() => {}); }

  window.NexusLights = { init, planView, renumber, roomOf, done, scan, apply, poll, open, fromVoice, fromPhone, groups, onCount, watts, loadSchedules, schedules: () => schedList.slice(), plugs: plugsOnly, list: () => bulbs.slice(), available: () => !!bridge() };
})();
