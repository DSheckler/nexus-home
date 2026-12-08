// NEXUS Home - luces Shelly de la casa (API local, sin nube ni claves).
// La app de la tablet busca las ampolletas en la red y les habla directo. Cada ampolleta guarda
// su propio nombre (por ejemplo «Cocina 2»). La habitación sale de dónde está en el plano; si no
// está ubicada, del nombre. Las de una misma habitación se controlan juntas o una por una.
// Los celulares mandan las órdenes por el servidor y la tablet las ejecuta.
(function () {
  "use strict";

  let N = null, seq = 0, scanning = null, pollTimer = null, lastReport = "";
  const pending = new Map();
  const bridge = () => window.NexusAndroid && window.NexusAndroid.lightCommand ? window.NexusAndroid : null;
  const KEY = "nexus.lights";
  let bulbs = (() => { try { return JSON.parse(localStorage.getItem(KEY) || "[]"); } catch { return []; } })();
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(bulbs)); } catch { /* */ } };
  const fold = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").trim();
  const TONES = { calida: 2700, neutra: 4000, fria: 6500 };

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
      const mine = bulbs.filter((b) => roomOf(b) === room && isAuto(b.name));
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

  // Busca todas las luces de la red (tarda ~10 s); conserva el orden conocido
  function scan() {
    const b = bridge();
    if (!b) return Promise.reject(new Error("Solo funciona en la app de la tablet"));
    if (scanning) return scanning;
    scanning = call((id) => { b.lightScan(id); return true; }, 40000).then((txt) => {
      const found = JSON.parse(txt || "[]");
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
    for (const b of bulbs.slice().sort((a, c) => (a.name || "").localeCompare(c.name || "", "es", { numeric: true }))) {
      const name = roomOf(b) || (b.name || "").trim() || "Sin nombre";
      const k = fold(name);
      if (!m.has(k)) m.set(k, { name, bulbs: [] });
      m.get(k).bulbs.push(b);
    }
    return [...m.values()].sort((a, b) => (a.name === "Sin nombre") - (b.name === "Sin nombre") || a.name.localeCompare(b.name, "es"));
  }

  function targets(t) {
    if (!t || t === "all" || /^tod/.test(fold(t))) return bulbs.slice();
    const f = fold(t);
    const byId = bulbs.filter((b) => b.id === t);
    if (byId.length) return byId;
    const byRoom = bulbs.filter((b) => fold(roomOf(b)) === f);
    if (byRoom.length) return byRoom;
    let hit = bulbs.filter((b) => fold(b.name) === f);
    if (!hit.length) hit = bulbs.filter((b) => b.name && (fold(b.name).includes(f) || f.includes(fold(b.name))));
    return hit;
  }

  async function setOne(b, args, retried) {
    try { await cmd(b.ip, "set", args); }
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
    if (!bulbs.length) await scan();
    const list = targets(c.target);
    if (!list.length) throw new Error(c.target && c.target !== "all" ? `No encuentro la luz «${c.target}»` : "No encontré luces en la red");
    const args = {};
    let on = typeof c.on === "boolean" ? c.on : undefined;
    if (c.toggle) on = !list.some((b) => b.on);
    const br = Number(c.brightness), ct = Number(c.ct) || TONES[fold(c.tone)] || 0;
    if (br > 0) { args.brightness = Math.max(1, Math.min(100, Math.round(br))); if (on === undefined) on = true; }
    if (ct) { args.ct = Math.max(2700, Math.min(6500, Math.round(ct))); if (on === undefined) on = true; }
    if (on !== undefined) args.on = on;
    if (!Object.keys(args).length) throw new Error("Orden no válida");
    const res = await Promise.allSettled(list.map((b) => setOne(b, args)));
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
    if (bad === list.length) throw new Error(bad === 1 ? "La ampolleta no responde" : "Las ampolletas no responden");
    return { count: list.length - bad, failed: bad, on: args.on };
  }

  // Estado real de cada una (por si alguien usó el interruptor o la app de Shelly)
  async function poll() {
    if (!bridge() || !bulbs.length || document.hidden) return;
    let lost = false;
    await Promise.all(bulbs.map(async (b) => {
      try {
        const s = JSON.parse(await cmd(b.ip, "status"));
        b.on = !!s.output; b.brightness = s.brightness; b.ct = s.ct; b.power = s.apower || 0; if (s.aenergy && s.aenergy.total != null) b.energy = s.aenergy.total; b.off = false;
      } catch { b.off = true; lost = true; }
    }));
    // Si alguna no contesta (p. ej. la apagaron en el interruptor) se busca de nuevo, pero como mucho cada 10 min
    if (lost && Date.now() - lastRescan > 10 * 60 * 1000) { lastRescan = Date.now(); await scan().catch(() => {}); }
    save(); changed();
    // Contador de energía de cada ampolleta (Wh acumulados): se manda cada 30 min
    if (Date.now() - lastEnergy > 29 * 60 * 1000) {
      const energy = {};
      bulbs.forEach((b) => { if (!b.off && b.energy != null) energy[b.id] = Math.round(b.energy * 10) / 10; });
      if (Object.keys(energy).length) { lastEnergy = Date.now(); report({ energy }); }
    }
  }
  let lastEnergy = 0, lastRescan = 0;

  async function rename(b, name) {
    await cmd(b.ip, "name", name);
    b.name = name.trim();
    save(); changed();
  }

  // Avisa al servidor (para los celulares y la voz) solo si algo cambió
  function report(extra) {
    if (!N || !bridge()) return;
    const list = bulbs.map((b) => ({ id: b.id, name: b.name || "", room: roomOf(b), on: !!b.on, brightness: b.brightness || 0, ct: b.ct || 0, power: Math.round(b.power || 0), off: !!b.off }));
    const key = JSON.stringify(list);
    if (!extra && key === lastReport) return;
    lastReport = key;
    N.api("/api/lights/state", { method: "POST", body: { bulbs: list, ...(extra || {}) } }).catch(() => { lastReport = ""; });
  }

  let listeners = [];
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
  async function fromPhone(m) {
    try { const r = await apply(m.cmd || {}); report({ id: m.id, ok: true, msg: r.failed ? `${r.failed} no respondieron` : "" }); }
    catch (e) { report({ id: m.id, ok: false, msg: e.message }); }
  }

  const onCount = () => bulbs.filter((b) => b.on && !b.off).length;

  // ---------- hoja «Luces» ----------
  function open() {
    const h = N.h;
    const status = h("p", { class: "sheet-sub lights-state" }, bulbs.length ? "" : "Buscando luces en la red…");
    const box = h("div", { class: "lights-list" });
    const use = h("div", { class: "lights-energy" });
    let energy = null;
    const fmt = (x, d) => Number(x || 0).toFixed(d).replace(".", ",");
    function drawUse() {
      const w = bulbs.filter((b) => b.on && !b.off).reduce((t, b) => t + (b.power || 0), 0);
      const cell = (k, v, sub) => h("div", {}, h("small", {}, k), h("b", {}, v), ...(sub ? [h("small", {}, sub)] : []));
      use.replaceChildren(
        cell("Ahora", `${fmt(w, 0)} W`),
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
      box.replaceChildren(
        h("div", { class: "lights-all" },
          h("button", { class: "btn primary", type: "button", onclick: act({ target: "all", on: true }) }, "Prender todas"),
          h("button", { class: "btn", type: "button", onclick: act({ target: "all", on: false }) }, "Apagar todas")),
        ...gs.map((g) => {
          const on = g.bulbs.filter((b) => b.on && !b.off).length, n = g.bulbs.length;
          const ref = g.bulbs.find((b) => b.on) || g.bulbs[0];
          const target = g.name === "Sin nombre" ? g.bulbs[0].id : g.name;
          const multiTarget = g.name === "Sin nombre" ? null : g.name;
          const bri = h("input", { type: "range", min: "1", max: "100", value: String(ref.brightness || 100), "aria-label": "Brillo " + g.name });
          const ct = h("input", { class: "ct", type: "range", min: "2700", max: "6500", step: "100", value: String(ref.ct || 2700), "aria-label": "Tono " + g.name });
          const send = (args) => multiTarget ? apply({ target: multiTarget, ...args }) : Promise.all(g.bulbs.map((b) => apply({ target: b.id, ...args })));
          bri.addEventListener("change", () => send({ brightness: Number(bri.value) }).catch((e) => { status.textContent = e.message; }));
          ct.addEventListener("change", () => send({ ct: Number(ct.value) }).catch((e) => { status.textContent = e.message; }));
          return h("div", { class: "light-row" + (on ? " on" : "") },
            h("div", { class: "light-head" },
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
            h("label", { class: "light-slider" }, h("span", {}, "Brillo"), bri),
            h("label", { class: "light-slider" }, h("span", {}, "Cálida"), ct, h("span", {}, "Fría")));
        }),
        h("div", { class: "lights-foot" },
          h("button", { class: "btn ghost", type: "button", onclick: openSetup }, "Nombrar ampolletas"),
          window.NexusHome.openHouse ? h("button", { class: "btn ghost", type: "button", onclick: () => window.NexusHome.openHouse() }, "Ver en el plano") : null,
          h("button", { class: "btn ghost", type: "button", onclick: () => { status.textContent = "Buscando luces en la red…"; scan().then(() => { status.textContent = `Encontré ${bulbs.length} luces.`; }).catch((e) => { status.textContent = e.message; }); } }, "Buscar de nuevo")));
    }
    listeners.push(() => { if (!box.isConnected) return false; draw(); });
    draw();
    window.NexusHome.openSheet("Luces", status, use, box);
    if (!bulbs.length) scan().then(() => { status.textContent = bulbs.length ? "" : "No encontré luces. ¿Están conectadas al Wi-Fi?"; }).catch((e) => { status.textContent = e.message; });
    else poll();
  }

  // Nombrar: cada ampolleta parpadea para saber cuál es; las del mismo lugar llevan el mismo nombre
  function openSetup() {
    const h = N.h;
    const rooms = [...new Set(["Cocina", "Salón", "Dormitorio 1", "Dormitorio 2", "Recibidor", "Baño", "Comedor", "Pasillo", ...bulbs.map((b) => b.name).filter(Boolean)])];
    const dl = h("datalist", { id: "lightRooms" }, ...rooms.map((r) => h("option", { value: r })));
    const status = h("p", { class: "sheet-sub" }, "Toca «Parpadear» para ver cuál es y escribe dónde está. Las que tengan el mismo nombre se prenden juntas.");
    const rows = bulbs.map((b, i) => {
      const input = h("input", { class: "ed-input", type: "text", maxlength: "40", value: b.name || "", placeholder: "Por ejemplo: Cocina", list: "lightRooms", "aria-label": "Nombre de la ampolleta " + (i + 1) });
      const blink = h("button", { class: "btn", type: "button" }, "Parpadear");
      blink.addEventListener("click", async () => { blink.disabled = true; try { await cmd(b.ip, "identify", ""); } catch (e) { status.textContent = e.message; } blink.disabled = false; });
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
        svg.append(sv("rect", { x: r.x, y: r.y, width: r.w, height: r.h, rx: 0.8, class: "room" }));
        svg.append(sv("text", { x: r.x + 1.6, y: r.y + 3.4, class: "room-name" }, r.name));
      }
      if (trayH) svg.append(sv("text", { x: 2, y: H + 3.6, class: "room-name" }, edit ? "Sin ubicar: arrástralas a su lugar" : "Sin ubicar"));
      bulbs.forEach((b, i) => {
        const p = pos.get(b.id);
        if (!p) return;
        const room = p.tray ? null : roomAt(plan, p.x, p.y);
        // Nombre solo si no es el de la habitación (o el número al ubicarlas)
        // Solo lo que distingue a la ampolleta dentro de su habitación («2» en «Cocina 2»)
        const label = edit ? String(i + 1) : !b.name ? String(i + 1) : room && fold(b.name).startsWith(fold(room.name)) ? b.name.slice(room.name.length).trim() : b.name;
        const g = sv("g", { class: "lamp" + (b.on && !b.off ? " on" : "") + (b.off ? " off" : ""), transform: `translate(${p.x} ${p.y})`, role: "button", tabindex: "0", "aria-label": (b.name || "Ampolleta " + (i + 1)) + (b.on ? ", prendida" : ", apagada") });
        g.append(sv("circle", { r: 4.2, class: "halo" }), sv("circle", { r: 2.2, class: "dot" }));
        if (label) g.append(sv("text", { y: 6.4, class: "lamp-name" }, label));
        attach(g, svg, b, p, H);
        svg.append(g);
      });
      editBtn.textContent = edit ? "Listo" : "Ubicar luces";
      hint.textContent = !bulbs.length ? "Todavía no hay luces. Se buscan solas en la red." :
        edit ? "Arrastra cada luz a su lugar; tócala para que parpadee. Si no tiene nombre, toma el de la habitación." :
          "Toca una luz para prenderla o apagarla.";
      wrap.replaceChildren(h("div", { class: "plan-top" }, hint, editBtn), svg);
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
        if (b.off) return N.toast("Esa luz no responde");
        b.on = !b.on; draw();
        apply({ target: b.id, on: b.on }).catch((err) => { N.toast(err.message); });
      });
    }

    listeners.push(() => { if (!wrap.isConnected) return false; if (!edit) draw(); });
    draw();
    return wrap;
  }

  function init(ctx) {
    N = ctx;
    if (!bridge()) return;
    // Primera búsqueda al abrir y estado real cada minuto; búsqueda completa cada 30 min
    setTimeout(() => { (bulbs.length ? poll() : scan()).catch(() => {}); }, 8000);
    pollTimer = setInterval(() => { poll().catch(() => {}); }, 60 * 1000);
    setInterval(() => { scan().catch(() => {}); loadPlan(); }, 30 * 60 * 1000);
    loadPlan();
  }
  function loadPlan() { N.api("/api/floorplan").then((r) => { if (r && r.plan) { savePlan(r.plan); changed(); } }).catch(() => {}); }

  window.NexusLights = { init, planView, renumber, roomOf, done, scan, apply, poll, open, fromVoice, fromPhone, groups, onCount, list: () => bulbs.slice(), available: () => !!bridge() };
})();
