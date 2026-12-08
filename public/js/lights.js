// NEXUS Home - luces Shelly de la casa (API local, sin nube ni claves).
// La app de la tablet busca las ampolletas en la red y les habla directo. Cada ampolleta guarda
// su propio nombre (por ejemplo «Cocina»); las que tienen el mismo nombre forman un grupo.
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
        bulbs = found.concat(kept).sort((a, b2) => a.id.localeCompare(b2.id));
        save(); changed();
      }
      return bulbs;
    }).finally(() => { scanning = null; });
    return scanning;
  }

  // Grupos por nombre; las sin nombre van juntas en «Sin nombre»
  function groups() {
    const m = new Map();
    for (const b of bulbs) {
      const name = (b.name || "").trim() || "Sin nombre";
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
        b.on = !!s.output; b.brightness = s.brightness; b.ct = s.ct; b.power = s.apower || 0; b.off = false;
      } catch { b.off = true; lost = true; }
    }));
    if (lost) await scan().catch(() => {});
    save(); changed();
  }

  async function rename(b, name) {
    await cmd(b.ip, "name", name);
    b.name = name.trim();
    save(); changed();
  }

  // Avisa al servidor (para los celulares y la voz) solo si algo cambió
  function report(extra) {
    if (!N || !bridge()) return;
    const list = bulbs.map((b) => ({ id: b.id, name: b.name || "", on: !!b.on, brightness: b.brightness || 0, ct: b.ct || 0, power: Math.round((b.power || 0) * 10) / 10, off: !!b.off }));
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
    const act = (c, msg) => async (e) => {
      const el = e && e.currentTarget; if (el) el.disabled = true;
      try { await apply(c); status.textContent = msg || ""; }
      catch (err) { status.textContent = err.message; }
      if (el) el.disabled = false;
    };
    function draw() {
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
                h("small", {}, n === 1 ? (on ? `Encendida · ${ref.brightness} %` : (g.bulbs[0].off ? "Sin conexión" : "Apagada")) : `${on} de ${n} encendidas`)),
              h("button", { class: "btn light-toggle" + (on ? " primary" : ""), type: "button",
                onclick: () => send({ on: !on }).then(() => { status.textContent = ""; }).catch((e) => { status.textContent = e.message; }) }, on ? "Apagar" : "Prender")),
            h("label", { class: "light-slider" }, h("span", {}, "Brillo"), bri),
            h("label", { class: "light-slider" }, h("span", {}, "Cálida"), ct, h("span", {}, "Fría")));
        }),
        h("div", { class: "lights-foot" },
          h("button", { class: "btn ghost", type: "button", onclick: openSetup }, "Nombrar ampolletas"),
          h("button", { class: "btn ghost", type: "button", onclick: () => { status.textContent = "Buscando luces en la red…"; scan().then(() => { status.textContent = `Encontré ${bulbs.length} luces.`; }).catch((e) => { status.textContent = e.message; }); } }, "Buscar de nuevo")));
    }
    listeners.push(() => { if (!box.isConnected) return false; draw(); });
    draw();
    window.NexusHome.openSheet("Luces", status, box);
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
    window.NexusHome.openSheet("Nombrar ampolletas", status, dl, ...rows,
      h("button", { class: "btn ghost", type: "button", onclick: open }, "‹ Volver a las luces"));
  }

  function init(ctx) {
    N = ctx;
    if (!bridge()) return;
    // Primera búsqueda al abrir y estado real cada minuto; búsqueda completa cada 30 min
    setTimeout(() => { (bulbs.length ? poll() : scan()).catch(() => {}); }, 8000);
    pollTimer = setInterval(() => { poll().catch(() => {}); }, 60 * 1000);
    setInterval(() => { scan().catch(() => {}); }, 30 * 60 * 1000);
  }

  window.NexusLights = { init, done, scan, apply, poll, open, fromVoice, fromPhone, groups, onCount, list: () => bulbs.slice(), available: () => !!bridge() };
})();
