/* NEXUS celular · Luces (diferido): se carga solo al abrir Casa → Luces, con la misma
   versión que el HTML (?v=VERSION). Si se abre Compras/Notas, este archivo ni se pide.
   Requiere devstate.js + roomsview.js (+ usagechart.js) cargados antes por movil.js. */
(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  let api = null, el = null, flash = () => {};
  // ---------- Luces: vista Habitaciones (roomsview.js + devstate.js, igual que la tablet) ----------
  // Las órdenes pasan por el servidor a la tablet (o a la nube de Shelly). Candados por habitación
  // y para los enchufes con las mismas claves y reglas que la tablet.
  const ltWait = new Map();
  let ltBulbs = [], ltEnergy = null, ltScheds = [], ltRooms = null;
  let ltLocks = null, ltAdapter = null, ltChart = null;
  function initLuces(ctx) {
    if (ltAdapter) return;
    api = ctx.api; el = ctx.el; flash = ctx.flash;
    ltLocks = NexusDevState.SectorLocks({ ttl: 30000 });
    ltAdapter = NexusRooms.serverAdapter({
    api, locks: ltLocks,
    onData: ({ bulbs, energy, schedules }) => {
      ltBulbs = bulbs;
      if (energy !== undefined) ltEnergy = energy;
      renderUse(ltEnergy, bulbs);
      if (schedules !== ltScheds) { ltScheds = schedules; renderScheds(); }
      if (document.activeElement !== $("scWhat")) fillSchedWhat(bulbs);
    },
    });
  }
  async function loadLights() {
    if (!ltRooms) ltRooms = NexusRooms.mount($("ltRooms"), ltAdapter, { className: "phone", empty: "Todavía no hay luces. Se buscan desde la tablet: Casa → Luces." });
    try { await ltAdapter.refresh(); }
    catch (e) { $("ltState").textContent = "No se pudieron cargar las luces."; }
  }
  // Estado nuevo que llega en vivo o tras una orden
  function renderLights(all, scheds) { ltAdapter.onLive({ type: "lightsstate", bulbs: all, schedules: scheds }); }
  // Consumo de las ampolletas (lo mide cada Shelly y lo suma el servidor)
  function renderUse(e, bulbs) {
    const f = (x, d) => Number(x || 0).toFixed(d).replace(".", ",");
    const w = bulbs.filter((b) => !b.off).reduce((t, b) => t + (b.power || 0), 0);
    $("ltUse").textContent = e
      ? `Consumo de luces y enchufes: ahora ${f(w, 0)} W. Hoy ${f(e.today.kwh, 2)} kWh (${f(e.today.kr, 2)} kr). Este mes ${f(e.month.kwh, 2)} kWh (${f(e.month.kr, 2)} kr).` + (e.prev ? ` Mes pasado ${f(e.prev.kr, 2)} kr.` : "")
      : (bulbs.length ? `Consumo de las luces ahora: ${f(w, 0)} W. El gasto en coronas aparece cuando la tablet lleve media hora midiendo.` : "");
  }
  function fillSchedWhat(all) {
    const sel = $("scWhat"), cur = sel.value; sel.replaceChildren();
    const rooms = [...new Set(all.filter((b) => b.kind !== "plug").map((b) => b.room).filter(Boolean))].sort((a, b) => a.localeCompare(b, "es"));
    const add = (v, t) => { const o = document.createElement("option"); o.value = v; o.textContent = t; sel.append(o); };
    for (const r of rooms) {
      const mine = all.filter((b) => b.kind !== "plug" && b.room === r);
      add("r:" + r, (mine.length > 1 ? "Luces de " : "Luz de ") + r);
      if (mine.length > 1) for (const b of mine) add("i:" + b.id, "· " + (b.name || "sin nombre"));
    }
    for (const b of all.filter((b) => b.kind !== "plug" && !b.room)) add("i:" + b.id, b.name || "Luz sin nombre");
    for (const b of all.filter((b) => b.kind === "plug")) add("p:" + b.id, "Enchufe: " + (b.name || "sin nombre"));
    if (cur && [...sel.options].some((o) => o.value === cur)) sel.value = cur;
  }
  function renderScheds() {
    const ul = $("scList"); ul.replaceChildren();
    if (!ltScheds.length) { ul.append(el("li", "empty", "Todavía no hay programaciones.")); return; }
    for (const g of ltScheds) {
      const li = el("li", g.enable ? "" : "paused");
      const txt = el("span", "txt", `${g.time} · ${g.on === false ? "Apagar" : "Prender"} ${g.label}`);
      txt.append(el("span", "meta", (g.once ? "Solo una vez" : g.days.charAt(0).toUpperCase() + g.days.slice(1)) + (g.enable ? "" : " · en pausa")));
      const sw = el("button", "ghost-btn", g.enable ? "Pausar" : "Activar"); sw.type = "button";
      sw.addEventListener("click", () => ltSend({ unschedule: { key: g.key, enable: !g.enable } }, sw));
      const del = el("button", "del", "✕"); del.type = "button"; del.setAttribute("aria-label", "Borrar programación");
      del.addEventListener("click", () => {
        if (del.dataset.sure !== "1") { del.dataset.sure = "1"; del.textContent = "¿Borrar?"; setTimeout(() => { del.dataset.sure = ""; del.textContent = "✕"; }, 4000); return; }
        ltSend({ unschedule: { key: g.key } }, del);
      });
      li.append(txt, sw, del); ul.append(li);
    }
  }
  $("scAdd").addEventListener("click", (e) => {
    const v = $("scWhat").value; if (!v) return;
    const k = v.slice(0, 1), id = v.slice(2);
    ltSend({ schedule: { target: id, kind: k === "p" ? "plug" : k === "r" ? "light" : undefined, on: $("scOn").value === "on", time: $("scTime").value, days: $("scDays").value } }, e.currentTarget);
  });
  // Programaciones: la orden va a la tablet, que la guarda en cada aparato
  async function ltSend(cmd, btn) {
    $("ltState").textContent = "Enviando…";
    if (btn) btn.disabled = true;
    const done = (text) => { $("ltState").textContent = text; if (btn) btn.disabled = false; };
    try {
      const j = await api("/api/lights", { method: "POST", body: cmd });
      if (j.done) { done(j.msg ? "Listo, pero " + j.msg + "." : "Listo."); if (Array.isArray(j.bulbs)) renderLights(j.bulbs); return; }
      const t = setTimeout(() => { ltWait.delete(j.id); done("No llegó respuesta de la tablet. Revisa que esté encendida."); loadLights(); }, 15000);
      ltWait.set(j.id, (ok, msg) => { clearTimeout(t); done(ok ? (msg ? "Listo, pero " + msg + "." : "Listo.") : "No se pudo: " + (msg || "la tablet no respondió")); if (!ok) loadLights(); });
    } catch (err) { done("No se pudo enviar: " + (err.message || "error")); loadLights(); }
  }

  // Otros aparatos (/api/devices): viven solo aquí, en Luces; ya no se duplican en Casa.
  function renderDevices(j) {
    const sec = $("hDevSec"), box = $("hDevices"); box.replaceChildren();
    const list = j && j.configured && Array.isArray(j.devices) ? j.devices : [];
    sec.classList.toggle("hidden", !list.length);
    for (const d of list) {
      const row = el("div", "h-row");
      const txt = el("span", "grow", d.name);
      txt.append(el("span", "sub", (d.room ? d.room + " · " : "") + (d.online ? (d.on ? "Encendido" : "Apagado") : "Desconectado")));
      const sw = el("button", "sw"); sw.type = "button"; sw.setAttribute("role", "switch"); sw.setAttribute("aria-checked", String(!!d.on)); sw.setAttribute("aria-label", d.name);
      if (!d.online) sw.disabled = true;
      sw.addEventListener("click", async () => {
        const on = sw.getAttribute("aria-checked") !== "true";
        sw.setAttribute("aria-checked", String(on));
        try { await api("/api/devices/" + d.key, { method: "POST", body: { on } }); } catch { sw.setAttribute("aria-checked", String(!on)); flash("No se pudo cambiar"); }
      });
      row.append(txt, sw); box.append(row);
    }
  }
  async function loadDevices() { try { renderDevices(await api("/api/devices")); } catch { renderDevices(null); } }

  // Entrada única desde movil.js: inicializa una vez y refresca en cada apertura.
  async function open(ctx) {
    initLuces(ctx);
    loadDevices();
    if (window.NexusUsageChart) {
      if (!ltChart) ltChart = window.NexusUsageChart.mount($("ltChart"), () => api("/api/lights/history"));
      else ltChart.refresh();
    }
    await loadLights();
  }
  function onLive(msg) {
    if (!ltAdapter) return; // Luces nunca se abrió: nada que pintar
    if (msg.id && ltWait.has(msg.id)) { ltWait.get(msg.id)(msg.ok, msg.msg); ltWait.delete(msg.id); }
    ltAdapter.onLive(msg);
  }
  window.NexusMovilLuces = { open, onLive, refresh: () => (ltAdapter ? loadLights() : Promise.resolve()) };
})();
