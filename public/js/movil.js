/* NEXUS celular: lógica (extraída de movil.html; se sirve con ?v=VERSION, immutable) */
(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const store = {
    get: (k) => { try { return localStorage.getItem("nexus.m." + k); } catch { return null; } },
    set: (k, v) => { try { localStorage.setItem("nexus.m." + k, v); } catch { /* sin almacenamiento */ } },
  };

  // Vinculación: el enlace lleva la clave en el fragmento (#k=...), que nunca se envía al servidor.
  // Se deja en la dirección a propósito: en iPhone, el icono de la pantalla de inicio guarda
  // esa dirección y no comparte los datos de Safari, así que la necesita para vincularse solo.
  const m = location.hash.match(/k=([a-f0-9]{32,128})/i);
  if (m) store.set("key", m[1]);
  const key = store.get("key");
  if (!key) {
    $("unpaired").classList.remove("hidden");
    $("pairForm").addEventListener("submit", (e) => {
      e.preventDefault();
      const code = ($("pairCode").value.match(/[a-f0-9]{32,128}/i) || [])[0];
      if (!code) { $("pairCode").value = ""; $("pairCode").placeholder = "Código no válido"; return; }
      location.replace(location.pathname + "#k=" + code);
      location.reload();
    });
    return;
  }
  if (!m) history.replaceState(null, "", location.pathname + "#k=" + key); // el icono siempre lleva su clave
  $("app").classList.remove("hidden");

  // Quién usa este celular (para firmar las notas)
  let PEOPLE = [];
  function renderWho() { $("who").textContent = store.get("who") ? "Soy " + store.get("who") : "¿Quién eres?"; }
  $("who").addEventListener("click", () => {
    const cur = PEOPLE.indexOf(store.get("who"));
    store.set("who", PEOPLE[(cur + 1) % PEOPLE.length]);
    renderWho();
  });
  renderWho();

  async function api(path, opts = {}) {
    const r = await fetch(path, {
      method: opts.method || "GET",
      headers: { Authorization: "Bearer " + key, ...(opts.body ? { "Content-Type": "application/json" } : {}) },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      cache: "no-store",
    });
    if (r.status === 401) { $("status").textContent = "Este enlace ya no es válido. Pide uno nuevo."; throw new Error("auth"); }
    if (r.status === 403) throw new Error("auth"); // sin permiso para esto (p. ej. invitados): se ignora
    const j = await r.json();
    if (!j.ok) throw new Error(j.error || "error");
    return j;
  }

  function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }

  // Sin re-render si no cambió: firma de lo último pintado (compra, sugerencias, notas)
  const sigOf = (v) => { try { return JSON.stringify(v); } catch { return null; } };
  let shopSig = null, sugSig = null, notesSig = null;

  // ---------- Compra ----------
  function renderShop(items) {
    const sig = sigOf(items); if (sig !== null && sig === shopSig) return; shopSig = sig;
    const ul = $("shopList");
    ul.replaceChildren();
    if (!items.length) { ul.append(el("li", "empty", "La lista está vacía")); return; }
    for (const it of items) {
      const li = el("li", it.done ? "done" : "");
      const chk = el("button", "check"); chk.type = "button"; chk.setAttribute("aria-label", (it.done ? "Desmarcar " : "Marcar ") + it.text);
      chk.addEventListener("click", async () => renderShop((await api("/api/shopping/" + it.id, { method: "PATCH", body: { done: !it.done } })).items));
      li.append(chk, el("span", "txt", it.text));
      ul.append(li);
    }
  }
  $("shopForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const t = $("shopInput").value.trim();
    if (!t) return;
    $("shopInput").value = "";
    renderShop((await api("/api/shopping", { method: "POST", body: { text: t } })).items);
  });
  // Sugerencias: lo que compran seguido y ya toca
  function renderSug(list) {
    const sig = sigOf(list || []); if (sig !== null && sig === sugSig) return; sugSig = sig;
    const box = $("shopSug");
    box.replaceChildren();
    box.classList.toggle("hidden", !list || !list.length);
    if (!list || !list.length) return;
    box.append(el("span", "", "¿Se acabó?"));
    for (const x of list) {
      const b = el("button", "", "+ " + x.text); b.type = "button";
      b.addEventListener("click", async () => { const j = await api("/api/shopping", { method: "POST", body: { text: x.text } }); renderShop(j.items); b.remove(); sugSig = null; if (box.children.length < 2) box.classList.add("hidden"); });
      box.append(b);
    }
  }

  // Fotos: se achican en el celular antes de enviarlas (más rápido y menos datos)
  function shrink(file, max = 1600) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const k = Math.min(1, max / Math.max(img.width, img.height));
        const c = document.createElement("canvas"); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
        c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(img.src);
        c.toBlob((b) => (b ? resolve(b) : reject(new Error("foto"))), "image/jpeg", 0.85);
      };
      img.onerror = () => reject(new Error("No se pudo abrir la foto"));
      img.src = URL.createObjectURL(file);
    });
  }
  async function sendPhoto(path, file, extra = {}) {
    const blob = await shrink(file);
    const r = await fetch(path, { method: "POST", headers: { Authorization: "Bearer " + key, "Content-Type": "image/jpeg", ...extra }, body: blob });
    const j = await r.json().catch(() => ({ ok: false, error: "Sin respuesta" }));
    if (!j.ok) throw new Error(j.error || "error");
    return j;
  }

  // ---------- Boletas del súper ----------
  const krR = (v) => Math.round(v).toLocaleString("es-CL") + " kr";
  function renderReceipts(r) {
    const c = r.current, p = r.previous;
    $("rcSum").textContent = c.count ? `En ${c.label}: ${krR(c.total)} con ${c.count} ${c.count === 1 ? "boleta" : "boletas"}` + (p.count ? ` · en ${p.label}: ${krR(p.total)}` : "") + "."
      : "Saca una foto a la boleta y NEXUS suma el gasto del mes.";
    const ul = $("rcList"); ul.replaceChildren();
    for (const x of (r.recent || []).slice(0, 8)) {
      const li = el("li");
      const txt = el("span", "txt", `${x.store} · ${krR(x.total)}`);
      txt.append(el("span", "meta", x.date.split("-").reverse().join("/") + (x.from ? " · " + x.from : "") + ` · ${x.items} artículos`));
      const del = el("button", "del", "×"); del.type = "button"; del.setAttribute("aria-label", "Quitar boleta");
      del.addEventListener("click", async () => renderReceipts(await api("/api/receipts/" + x.id, { method: "DELETE" })));
      li.append(txt, del); ul.append(li);
    }
    ul.parentElement.classList.toggle("hidden", !(r.recent || []).length);
  }
  async function loadReceipts() { try { renderReceipts(await api("/api/receipts")); } catch { /* invitados o sin red */ } }
  $("rcFile").addEventListener("change", async () => {
    const f = $("rcFile").files[0];
    $("rcFile").value = "";
    if (!f) return;
    $("rcBtn").textContent = "Leyendo la boleta…";
    try {
      const j = await sendPhoto("/api/receipts", f, { "X-From": encodeURIComponent(store.get("who") || "") });
      renderReceipts(j);
      flash(`Boleta de ${j.receipt.store}: ${krR(j.receipt.total)}`);
    } catch (err) { flash(err.message || "No se pudo leer la boleta"); }
    $("rcBtn").textContent = "Agregar boleta (foto)";
  });

  $("clearDone").addEventListener("click", async () => renderShop((await api("/api/shopping/comprados", { method: "DELETE" })).items));

  // ---------- Notas ----------
  function renderNotes(notes) {
    const sig = sigOf(notes); if (sig !== null && sig === notesSig) return; notesSig = sig;
    const ul = $("noteList");
    ul.replaceChildren();
    if (!notes.length) { ul.append(el("li", "empty", "No hay notas en el panel")); return; }
    for (const n of notes.slice().reverse()) {
      const li = el("li");
      if (n.kind === "voice") {
        const play = el("button", "play", "▶"); play.type = "button"; play.setAttribute("aria-label", "Escuchar nota de voz");
        play.addEventListener("click", () => playVoice(n, play));
        li.append(play);
      }
      const txt = el("span", "txt", n.kind === "voice" ? "Nota de voz · " + Math.floor(n.seconds / 60) + ":" + String(n.seconds % 60).padStart(2, "0") : n.text);
      txt.append(el("span", "meta", "Para " + n.to + (n.from ? " · de " + n.from : "")));
      const del = el("button", "del", "×"); del.type = "button"; del.setAttribute("aria-label", "Quitar nota");
      del.addEventListener("click", async () => renderNotes((await api("/api/notes/" + n.id, { method: "DELETE" })).notes));
      li.append(txt, del);
      ul.append(li);
    }
  }
  $("noteForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const text = $("noteText").value.trim();
    if (!text) return;
    $("noteText").value = "";
    // Para una persona que no está: se guarda como recado y aparece cuando llegue
    if ($("noteWhenHome").checked && $("noteTo").value !== "Todos") {
      const r = await api("/api/errands", { method: "POST", body: { to: $("noteTo").value, text, from: store.get("who") || "" } });
      $("noteWhenHome").checked = false;
      if (r.now) load();
      flash(r.now ? `${$("noteTo").value} ya está en casa: la nota está en el panel` : `Se mostrará cuando llegue ${$("noteTo").value}`);
      return;
    }
    renderNotes((await api("/api/notes", { method: "POST", body: { to: $("noteTo").value, text, from: store.get("who") || "" } })).notes);
    $("status").textContent = "Nota enviada al panel";
    setTimeout(() => ($("status").textContent = ""), 2500);
  });

  $("noteTo").addEventListener("change", () => $("whenHomeWrap").classList.toggle("hidden", $("noteTo").value === "Todos"));

  // ---------- Recetas: enlace o foto → modo cocina en la tablet ----------
  function recipeDone(r) {
    const box = $("rpResult"); box.replaceChildren();
    box.append(el("p", "meta2", `«${r.title}» está abierta en la tablet (${r.steps.length} pasos).`));
    if (r.ingredients.length) {
      const b = el("button", "ghost-btn", "Pasar los ingredientes a la compra"); b.type = "button"; b.style.width = "100%";
      b.addEventListener("click", async () => { const j = await api("/api/shopping", { method: "POST", body: { text: r.ingredients.slice(0, 30) } }); renderShop(j.items); b.disabled = true; b.textContent = "Ingredientes agregados"; });
      box.append(b);
    }
  }
  $("rpForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const url = $("rpUrl").value.trim();
    if (!url) return;
    const btn = $("rpForm").querySelector("button"); btn.disabled = true; btn.textContent = "Leyendo la receta…";
    try { const j = await api("/api/recipe", { method: "POST", body: { url } }); $("rpUrl").value = ""; recipeDone(j.recipe); }
    catch (err) { flash(err.message || "No se pudo abrir la receta"); }
    btn.disabled = false; btn.textContent = "Abrir en la tablet";
  });
  $("rpFile").addEventListener("change", async () => {
    const f = $("rpFile").files[0];
    $("rpFile").value = "";
    if (!f) return;
    $("rpBtn").textContent = "Leyendo la receta…";
    try { recipeDone((await sendPhoto("/api/recipe/photo", f)).recipe); }
    catch (err) { flash(err.message || "No se pudo leer la receta"); }
    $("rpBtn").textContent = "Foto de una receta";
  });

  // ---------- Quién está en casa ----------
  const hmT = (t) => new Date(t).toLocaleTimeString("es-CL", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Europe/Stockholm" });
  function renderPresence(p) {
    const box = $("hPresence"); box.replaceChildren();
    const names = Object.keys(p || {});
    if (!names.length) box.append(el("p", "meta2", "Nadie avisa todavía. Toca «Llegué» o «Salí», o configura el Atajo del iPhone (abajo)."));
    for (const n of names) box.append(el("p", "", `${n}: ${p[n].home ? "en casa desde las " : "salió a las "}${hmT(p[n].at)}`));
  }
  async function loadPresence() { try { renderPresence((await api("/api/presence")).presence); } catch { /* */ } }
  async function setPresence(state) {
    const who = store.get("who");
    if (!who) { flash("Primero elige quién eres (arriba a la derecha)"); return; }
    try {
      const r = await api("/api/presence", { method: "POST", body: { who, state } });
      renderPresence(r.presence);
      flash(r.home ? (r.delivered.length ? `Tienes ${r.delivered.length} ${r.delivered.length === 1 ? "recado" : "recados"} en el panel` : "Listo: en casa") : "Listo: fuera de casa");
    } catch (err) { flash(err.message || "No se pudo avisar"); }
  }
  $("prHome").addEventListener("click", () => setPresence("llegue"));
  $("prAway").addEventListener("click", () => setPresence("sali"));
  $("prUrl").textContent = location.origin + "/api/presence";
  $("prAuth").textContent = "Bearer " + key;

  // ---------- Notas de voz ----------
  let player = null;
  async function playVoice(n, btn) {
    if (player) { player.audio.pause(); URL.revokeObjectURL(player.url); const same = player.id === n.id; player.btn.textContent = "▶"; player = null; if (same) return; }
    btn.textContent = "…";
    try {
      const r = await fetch("/api/notes/" + n.id + "/audio", { headers: { Authorization: "Bearer " + key } });
      if (!r.ok) throw new Error();
      const url = URL.createObjectURL(await r.blob());
      const audio = new Audio(url);
      player = { id: n.id, audio, url, btn };
      audio.onended = () => { btn.textContent = "▶"; URL.revokeObjectURL(url); player = null; };
      btn.textContent = "■";
      await audio.play();
    } catch { btn.textContent = "▶"; player = null; $("status").textContent = "No se pudo reproducir la nota"; }
  }

  const MAX_REC = 60;
  let rec = null; // { recorder, chunks, stream, start, timer }
  const canRecord = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder);
  if (!canRecord) { $("recBtn").disabled = true; $("recHint").textContent = "Este navegador no permite grabar audio."; }
  function pickMime() {
    for (const t of ["audio/mp4", "audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"]) {
      if (MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(t)) return t;
    }
    return "";
  }
  async function startRec() {
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); }
    catch { $("status").textContent = "Permite el micrófono para grabar notas de voz"; return; }
    const mime = pickMime();
    const recorder = new MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond: 48000 } : undefined);
    rec = { recorder, chunks: [], stream, start: Date.now(), timer: null };
    recorder.ondataavailable = (e) => { if (e.data && e.data.size) rec.chunks.push(e.data); };
    recorder.onstop = sendRec;
    recorder.start(1000);
    $("recBtn").classList.add("on");
    const tickRec = () => {
      const s = Math.floor((Date.now() - rec.start) / 1000);
      $("recText").textContent = "Grabando " + Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0") + " · toca para enviar";
      if (s >= MAX_REC) stopRec();
    };
    tickRec(); rec.timer = setInterval(tickRec, 250);
  }
  function stopRec() {
    if (!rec || rec.recorder.state === "inactive") return;
    clearInterval(rec.timer);
    rec.recorder.stop();
    rec.stream.getTracks().forEach((t) => t.stop());
  }
  async function sendRec() {
    const r = rec; rec = null;
    $("recBtn").classList.remove("on");
    $("recText").textContent = "Grabar nota de voz";
    const seconds = Math.max(1, Math.round((Date.now() - r.start) / 1000));
    const type = (r.recorder.mimeType || (r.chunks[0] && r.chunks[0].type) || "audio/mp4");
    const blob = new Blob(r.chunks, { type });
    if (seconds < 1 || blob.size < 500) { $("status").textContent = "La grabación es demasiado corta"; return; }
    $("recBtn").disabled = true; $("status").textContent = "Enviando nota de voz…";
    try {
      const res = await fetch("/api/notes/voice", {
        method: "POST", body: blob,
        headers: { Authorization: "Bearer " + key, "Content-Type": type, "X-Note-To": encodeURIComponent($("noteTo").value),
          "X-Note-From": encodeURIComponent(store.get("who") || ""), "X-Note-Seconds": String(seconds) },
      });
      const j = await res.json();
      if (!j.ok) throw new Error(j.error);
      renderNotes(j.notes);
      $("status").textContent = "Nota de voz enviada al panel";
    } catch (e) { $("status").textContent = "No se pudo enviar: " + (e.message || "sin conexión"); }
    $("recBtn").disabled = false;
    setTimeout(() => ($("status").textContent = ""), 3000);
  }
  $("recBtn").addEventListener("click", () => (rec ? stopRec() : startRec()));

  // ---------- Conexión en vivo: los cambios de otros llegan al momento ----------
  let live = null, liveRetry = 2000, livePing = null, livePong = 0, liveSeen = false;
  function connectLive() {
    if (!window.WebSocket || document.visibilityState !== "visible") return;
    if (live && live.readyState <= 1) return; // ya hay una conexión abierta o abriéndose
    try { live = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/api/live", ["nexus", key]); }
    catch { return; }
    live.onopen = () => {
      liveRetry = 2000; livePong = Date.now(); clearInterval(livePing);
      // Al reconectar se refresca lo que pudo cambiar mientras no había conexión
      if (liveSeen) { load(); if (store.get("tab") === "lights") openLights(); }
      liveSeen = true;
      // Si el servidor deja de contestar (conexión muerta), se cierra y se abre otra
      livePing = setInterval(() => {
        if (Date.now() - livePong > 60000) { try { live.close(); } catch { /* */ } return; }
        try { live.send("ping"); } catch { /* */ }
      }, 20000);
    };
    live.onmessage = (ev) => {
      livePong = Date.now();
      if (ev.data === "pong") return;
      let msg; try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.type === "shopping" && Array.isArray(msg.items)) renderShop(msg.items);
      if (msg.type === "presence" && msg.presence) renderPresence(msg.presence);
      if (msg.type === "lightsstate" && window.NexusMovilLuces) window.NexusMovilLuces.onLive(msg);
      if (msg.type === "tvresult" && tvWait.has(msg.id)) { tvWait.get(msg.id)(msg.ok, msg.msg); tvWait.delete(msg.id); }
      if (msg.type === "receipts" && store.get("tab") === "shop") loadReceipts();
      if (msg.type === "notes" && Array.isArray(msg.notes) && !player) renderNotes(msg.notes);
      if (msg.type === "powerMonth" && msg.powerMonth) renderPower(msg.powerMonth);
      if (msg.type === "chores" && Array.isArray(msg.chores)) renderChores(msg.chores);
      if (msg.type === "plants" && Array.isArray(msg.plants) && store.get("tab") === "house") renderPlants(msg.plants);
      if (msg.type === "menu" && Array.isArray(msg.menu) && !document.activeElement.closest("#menuList")) renderMenu(msg.menu);
    };
    live.onclose = () => { clearInterval(livePing); live = null; if (document.visibilityState === "visible") { setTimeout(connectLive, liveRetry); liveRetry = Math.min(liveRetry * 2, 60000); } };
    live.onerror = () => { try { live.close(); } catch { /* */ } };
  }
  connectLive();
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    // Al volver a la app la conexión puede estar muerta sin avisar: se prueba y si no, se rehace
    if (live && live.readyState === 1) { try { live.send("ping"); } catch { /* */ } if (Date.now() - livePong > 30000) { try { live.close(); } catch { /* */ } live = null; } }
    if (!live || live.readyState > 1) { live = null; connectLive(); }
    if (store.get("tab") === "lights") openLights();
  });

  // ---------- Luz: gasto del mes y kWh de la factura ----------
  const MES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
  const krf = (v) => "~" + Math.round(v).toLocaleString("es-CL") + " kr";
  (function months() {
    const d = new Date(); d.setDate(1);
    for (let i = 0; i < 3; i++) {
      d.setMonth(d.getMonth() - 1);
      const v = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
      $("pwMonth").append(new Option(MES[d.getMonth()] + " " + d.getFullYear(), v));
    }
  })();
  function renderPower(pm) {
    const c = pm.current;
    if (c) {
      $("pwNow").textContent = krf(c.kr); $("pwNowL").textContent = `${c.label.split(" ")[0]} hasta hoy · ~${c.kwh} kWh`;
      $("pwFc").textContent = krf(c.forecastKr); $("pwFcL").textContent = `previsión del mes · ~${c.forecastKwh} kWh`;
      $("pwBasis").textContent = `Estimado con ${c.basis} y el precio real de cada hora, con red, impuesto e IVA.`;
    }
    renderAppl(c);
    const ul = $("pwList"); ul.replaceChildren();
    if (!pm.past || !pm.past.length) { const li = el("li", "empty", "Aún no hay ninguno."); ul.append(li); return; }
    for (const r of pm.past) {
      const li = el("li");
      const txt = el("span", "txt", r.label.charAt(0).toUpperCase() + r.label.slice(1) + " · " + krf(r.kr));
      txt.append(el("span", "meta", r.kwh + " kWh"));
      const del = el("button", "del", "✕"); del.type = "button"; del.setAttribute("aria-label", "Quitar");
      del.addEventListener("click", async () => {
        try { renderPower(await api("/api/power/readings/" + r.month, { method: "DELETE" })); } catch { /* */ }
      });
      li.append(txt, del); ul.append(li);
    }
  }
  // Equipos de la casa
  function renderAppl(c) {
    const ul = $("pwAppl"); ul.replaceChildren();
    if (!c || !c.breakdown) {
      ul.append(el("li", "empty", "Aún no hay equipos anotados."));
      $("pwApplNote").textContent = "Anota los equipos siempre encendidos o de uso diario y el mes se calcula con ellos y con lo que miden los Shelly.";
      $("pwApplEdit").textContent = "Agregar equipos"; return;
    }
    $("pwApplEdit").textContent = "Editar equipos";
    const f = (x) => String(x).replace(".", ",");
    for (const r of c.breakdown) {
      const li = el("li"); const txt = el("span", "txt", `${r.name} · ${krf(r.kr)}`);
      txt.append(el("span", "meta", r.measured
        ? `Medido: hoy ${f(r.measured.today)} kWh · este mes ${f(r.measured.month)} kWh (${f(r.measured.monthKr)} kr) · ${r.share} %`
        : `${f(r.kwhDay)} kWh al día · ${f(r.kwhMonth)} kWh al mes · ${r.share} %`));
      li.append(txt); ul.append(li);
    }
    const sum = c.breakdown.reduce((t, r) => t + r.kwhDay, 0);
    $("pwApplNote").textContent = c.billPerDay ? `La última factura da ${f(c.billPerDay)} kWh al día; la lista suma ${f(Math.round(sum * 10) / 10)}.` : "";
  }
  let apItems = [];
  function drawApplEd() {
    const box = $("pwApplRows"); box.replaceChildren();
    apItems.forEach((a, i) => {
      const row = el("div", "ap-row");
      const name = document.createElement("input"); Object.assign(name, { type: "text", maxLength: 50, value: a.name || "", placeholder: "Equipo", className: "ap-name" }); name.setAttribute("aria-label", "Equipo");
      name.addEventListener("input", () => { a.name = name.value; });
      const mode = document.createElement("select"); mode.setAttribute("aria-label", "Cómo se mide");
      for (const [v, t] of [["w", "Watts y horas"], ["y", "kWh al año"]]) { const o = document.createElement("option"); o.value = v; o.textContent = t; mode.append(o); }
      const year = Number(a.kwhYear) > 0 || a.mode === "y"; mode.value = year ? "y" : "w";
      mode.addEventListener("change", () => { a.mode = mode.value; if (mode.value === "w") delete a.kwhYear; else a.kwhYear = a.kwhYear || 200; drawApplEd(); });
      const num = (v, ph, set) => { const n = document.createElement("input"); Object.assign(n, { type: "number", inputMode: "decimal", min: "0", step: "any", value: v == null ? "" : String(v), placeholder: ph }); n.setAttribute("aria-label", ph); n.addEventListener("input", () => set(Number(n.value))); return n; };
      const del = el("button", "ghost-btn", "Quitar"); del.type = "button";
      del.addEventListener("click", () => { apItems.splice(i, 1); drawApplEd(); });
      row.append(name, mode);
      if (year) row.append(num(a.kwhYear, "kWh al año", (v) => { a.kwhYear = v; }));
      else row.append(num(a.w, "Watts", (v) => { a.w = v; }), num(a.h, "Horas al día", (v) => { a.h = v; }));
      row.append(del); box.append(row);
    });
  }
  $("pwApplEdit").addEventListener("click", async () => {
    const ed = $("pwApplEd");
    if (!ed.classList.contains("hidden")) { ed.classList.add("hidden"); return; }
    try {
      const j = await api("/api/appliances");
      apItems = (j.items && j.items.length ? j.items : j.examples || []).map((a) => ({ ...a }));
      if (!j.items || !j.items.length) $("status").textContent = "Valores típicos de ejemplo: cámbialos por los de ustedes";
    } catch { apItems = []; }
    drawApplEd(); ed.classList.remove("hidden");
  });
  $("pwApplAdd").addEventListener("click", () => { apItems.push({ name: "", w: 0, h: 0 }); drawApplEd(); });
  $("pwApplSave").addEventListener("click", async (e) => {
    const b = e.currentTarget; b.disabled = true;
    try {
      const items = apItems.map(({ mode, ...a }) => (mode === "y" ? { name: a.name, kwhYear: a.kwhYear } : mode === "w" ? { name: a.name, w: a.w, h: a.h } : a));
      const j = await api("/api/appliances", { method: "PUT", body: { items } });
      if (j.powerMonth) renderPower(j.powerMonth);
      $("pwApplEd").classList.add("hidden"); $("status").textContent = "Equipos guardados";
    } catch (err) { $("status").textContent = err.message || "No se pudo guardar"; }
    b.disabled = false; setTimeout(() => ($("status").textContent = ""), 3000);
  });
  async function loadPower() {
    try { renderPower(await api("/api/power/month")); } catch { /* sin conexión */ }
  }
  $("pwForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!$("pwKwh").value) return;
    try {
      renderPower(await api("/api/power/readings", { method: "POST", body: { month: $("pwMonth").value, kwh: $("pwKwh").value } }));
      $("pwKwh").value = ""; $("status").textContent = "Consumo guardado";
    } catch (err) { $("status").textContent = err.message || "No se pudo guardar"; }
    setTimeout(() => ($("status").textContent = ""), 3000);
  });

  // ---------- Menú de la semana ----------
  const fMenuDay = new Intl.DateTimeFormat("es-CL", { weekday: "long", day: "numeric", month: "short", timeZone: "UTC" });
  function renderMenu(list) {
    const ul = $("menuList"); ul.replaceChildren();
    list.forEach((d, i) => {
      const li = el("li", "menu-li" + (i === 0 ? " today" : ""));
      li.append(el("div", "d", i === 0 ? "Hoy" : i === 1 ? "Mañana" : fMenuDay.format(new Date(d.date + "T12:00:00Z"))));
      const meal = el("input"); meal.type = "text"; meal.maxLength = 80; meal.placeholder = "¿Qué cenamos?"; meal.value = d.meal || "";
      const ing = el("input"); ing.type = "text"; ing.maxLength = 300; ing.placeholder = "Ingredientes (opcional)"; ing.value = (d.ingredients || []).join(", ");
      const save = async () => { try { await api("/api/menu/" + d.date, { method: "PUT", body: { meal: meal.value, ingredients: ing.value } }); } catch { /* */ } };
      meal.addEventListener("change", save); ing.addEventListener("change", save);
      li.append(meal, ing); ul.append(li);
    });
  }
  async function loadMenu() { try { renderMenu((await api("/api/menu")).menu); } catch { /* sin conexión */ } }
  $("menuShop").addEventListener("click", async () => {
    try {
      const j = await api("/api/menu/shop", { method: "POST", body: {} });
      renderShop(j.items);
      $("status").textContent = j.added.length ? "Añadido a la compra: " + j.added.join(", ") : "Ya estaba todo en la lista";
    } catch (err) { $("status").textContent = err.message || "No se pudo"; }
    setTimeout(() => ($("status").textContent = ""), 4000);
  });

  // ---------- Casa: plantas, luces, familia lejos y vacaciones ----------
  const fShortDay = new Intl.DateTimeFormat("es-CL", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
  const niceDay = (k) => fShortDay.format(new Date(k + "T12:00:00Z"));
  const flash = (t) => { $("status").textContent = t; setTimeout(() => ($("status").textContent = ""), 3000); };
  function renderPlants(list) {
    const box = $("hPlants"); box.replaceChildren();
    if (!list.length) { box.append(el("p", "meta2", "No hay plantas anotadas (se agregan desde el panel).")); return; }
    for (const p of list) {
      const row = el("div", "h-row");
      const txt = el("span", "grow", p.name);
      txt.append(el("span", "sub", p.pending ? (p.late ? `Atrasado ${p.late} días` : "Toca regar hoy") : `Próximo riego: ${niceDay(p.due)}`));
      const b = el("button", "small-btn", "Regadas"); b.type = "button";
      b.addEventListener("click", async () => { try { renderPlants((await api("/api/plants/" + p.id + "/water", { method: "POST" })).plants); flash("¡Regadas!"); } catch { /* */ } });
      row.append(txt, b); box.append(row);
    }
  }
  const ZONES = [["Chile", "America/Santiago"], ["Argentina", "America/Argentina/Buenos_Aires"], ["España", "Europe/Madrid"], ["México", "America/Mexico_City"],
    ["Colombia", "America/Bogota"], ["Perú", "America/Lima"], ["Uruguay", "America/Montevideo"], ["Venezuela", "America/Caracas"], ["Ecuador", "America/Guayaquil"],
    ["Bolivia", "America/La_Paz"], ["Paraguay", "America/Asuncion"], ["Brasil", "America/Sao_Paulo"], ["Cuba", "America/Havana"], ["Nueva York", "America/New_York"], ["Londres", "Europe/London"]];
  for (const [n, tz] of ZONES) $("abZone").append(new Option(n, tz));
  let abroad = [];
  const timeIn = (tz) => new Intl.DateTimeFormat("es-CL", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: tz }).format(new Date());
  function renderAbroad(list) {
    abroad = list;
    const box = $("hAbroad"); box.replaceChildren();
    for (const [i, x] of list.entries()) {
      const row = el("div", "h-row");
      const txt = el("span", "grow", x.name); txt.append(el("span", "sub", "Allí son las " + timeIn(x.tz)));
      const del = el("button", "del", "✕"); del.type = "button"; del.setAttribute("aria-label", "Quitar");
      del.addEventListener("click", () => saveAbroad(abroad.filter((_, j) => j !== i)));
      row.append(txt, del); box.append(row);
    }
    $("abAdd").disabled = list.length >= 3;
  }
  async function saveAbroad(list) {
    try { renderAbroad((await api("/api/abroad", { method: "PUT", body: { abroad: list } })).abroad); } catch (err) { flash(err.message || "No se pudo guardar"); }
  }
  $("abAdd").addEventListener("click", () => {
    const tz = $("abZone").value;
    const name = $("abName").value.trim() || ZONES.find((z) => z[1] === tz)[0];
    $("abName").value = "";
    saveAbroad([...abroad, { name, tz }]);
  });
  function renderVacation(v) {
    $("vacFrom").value = v ? v.from : ""; $("vacTo").value = v ? v.to : "";
    $("vacState").textContent = v ? `De vacaciones del ${niceDay(v.from)} al ${niceDay(v.to)}.` : "El panel se atenúa, las alarmas no suenan y no hay resúmenes mientras estén fuera.";
    $("vacOff").disabled = !v;
  }
  $("vacSave").addEventListener("click", async () => {
    try { renderVacation((await api("/api/vacation", { method: "PUT", body: { from: $("vacFrom").value, to: $("vacTo").value } })).vacation); flash("Vacaciones guardadas. ¡Buen viaje!"); }
    catch (err) { flash(err.message || "Revisa las fechas"); }
  });
  $("vacOff").addEventListener("click", async () => {
    try { await api("/api/vacation", { method: "DELETE" }); renderVacation(null); flash("Modo vacaciones quitado"); } catch { /* */ }
  });
  async function loadHouse() { // Casa: presencia y plantas (los aparatos viven en Luces)
    try { renderPlants((await api("/api/plants")).plants); } catch { /* sin conexión */ }
  }
  async function loadAbroad() { try { renderAbroad((await api("/api/abroad")).abroad); } catch { /* */ } }
  async function loadVacation() { try { renderVacation((await api("/api/vacation")).vacation); } catch { /* */ } }

  // ---------- Tareas de la casa ----------
  function renderChores(list) {
    const ul = $("choreList"); ul.replaceChildren();
    if (!list.length) { ul.append(el("li", "empty", "Aún no hay tareas.")); return; }
    for (const c of list) {
      const li = el("li", c.dueIn <= 0 ? "due" : "");
      const when = c.dueIn < 0 ? `atrasada ${-c.dueIn} d` : c.dueIn === 0 ? "toca hoy" : c.dueIn === 1 ? "mañana" : `en ${c.dueIn} días`;
      const txt = el("span", "txt", c.name);
      txt.append(el("span", "meta", when + (c.who ? " · le toca a " + c.who : "")));
      const done = el("button", "chore-done", "Hecho"); done.type = "button";
      done.addEventListener("click", async () => {
        try { const j = await api("/api/chores/" + c.id + "/done", { method: "POST" }); renderChores(j.chores); $("status").textContent = "Hecho: " + c.name; setTimeout(() => ($("status").textContent = ""), 2500); } catch { /* */ }
      });
      li.append(txt, done); ul.append(li);
    }
  }
  async function loadChores() { try { renderChores((await api("/api/chores")).chores); } catch { /* sin conexión */ } }
  $("choreForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = $("choreName").value.trim();
    if (!name) return;
    try { const j = await api("/api/chores", { method: "POST", body: { name, every: Number($("choreEvery").value) } }); renderChores(j.chores); $("choreName").value = ""; }
    catch (err) { $("status").textContent = err.message || "No se pudo agregar"; }
  });

  // ---------- Invitar: enlace temporal para una visita ----------
  $("inviteBtn").addEventListener("click", async () => {
    try {
      const j = await api("/api/guests", { method: "POST", body: { hours: 24 } });
      const url = j.guest.url;
      if (navigator.share) { await navigator.share({ title: "NEXUS · lista de compras", text: "Lista de compras y notas de casa (válido 24 h)", url }).catch(() => {}); }
      else if (navigator.clipboard) { await navigator.clipboard.writeText(url); $("status").textContent = "Enlace copiado: válido 24 horas"; }
      else prompt("Enlace de invitado (24 h):", url);
    } catch (err) { $("status").textContent = err.message || "No se pudo crear el enlace"; }
  });

  // ---------- Cumpleaños desde un archivo de Contactos (vCard) ----------
  // El archivo se lee en el propio celular: al servidor solo van los nombres y las fechas.
  function birthdaysFromVcf(text) {
    const lines = text.replace(/\r?\n[ \t]/g, "").split(/\r?\n/); // líneas "dobladas" del formato vCard
    const out = [];
    let name = "", bday = "";
    const unesc = (v) => v.replace(/\\([,;\\])/g, "$1").replace(/\\n/gi, " ").trim();
    for (const line of lines) {
      const up = line.toUpperCase();
      if (up.startsWith("BEGIN:VCARD")) { name = ""; bday = ""; continue; }
      if (up.startsWith("FN") && /^FN[;:]/i.test(line)) { name = unesc(line.slice(line.indexOf(":") + 1)); continue; }
      if (!name && /^N[;:]/i.test(line)) { const p = line.slice(line.indexOf(":") + 1).split(";"); name = unesc([p[1], p[0]].filter(Boolean).join(" ")); continue; }
      if (/^(item\d+\.)?BDAY[;:]/i.test(line)) { bday = line.slice(line.lastIndexOf(":") + 1).trim(); continue; }
      if (up.startsWith("END:VCARD")) {
        let m = bday.match(/^(\d{4})-?(\d{2})-?(\d{2})/) || bday.match(/^--(\d{2})-?(\d{2})/);
        if (name && m) {
          const date = m.length === 4 ? `${m[1]}-${m[2]}-${m[3]}` : `${m[1]}-${m[2]}`;
          out.push({ name, date });
        }
      }
    }
    return out;
  }
  $("vcfFile").addEventListener("change", async (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = "";
    if (!file) return;
    try {
      const items = birthdaysFromVcf(await file.text());
      if (!items.length) { $("status").textContent = "No encontré cumpleaños en ese archivo"; return; }
      if (!confirm(`Encontré ${items.length} cumpleaños. ¿Enviarlos a NEXUS? (Sustituyen a los importados antes; los guardados a mano no se tocan.)`)) return;
      const j = await api("/api/dates/import", { method: "POST", body: { items } });
      $("status").textContent = j.message || "Cumpleaños importados";
    } catch (err) { $("status").textContent = "No se pudo importar: " + (err.message || "error"); }
    setTimeout(() => ($("status").textContent = ""), 5000);
  });

  // ---------- Navegación: 4 destinos inferiores (Inicio/Casa/Familia/Más) ----------
  // Cada vista de siempre cuelga de un destino; los ids y la API no cambian.
  // Inicio: Compras, Notas, avisos y frecuentes · Casa: Luces, Tele, presencia y plantas
  // Familia: Menú, Tareas, Recados y familia lejos · Más: Luz/Energía y ajustes
  // (vacaciones, invitados, cumpleaños). Recados es la misma vista de Notas, en Familia.
  const VIEWS = {
    shop: { dest: "inicio", section: "shop", chip: "tabShop" },
    notes: { dest: "inicio", section: "notes", chip: "tabNotes" },
    lights: { dest: "casa", section: "lights", chip: "tabLights" },
    tv: { dest: "casa", section: "tv", chip: "tabTv" },
    house: { dest: "casa", section: "house", chip: "tabHouse" },
    menu: { dest: "familia", section: "menu", chip: "tabMenu" },
    chores: { dest: "familia", section: "chores", chip: "tabChores" },
    errands: { dest: "familia", section: "notes", chip: "tabErrands" },
    abroad: { dest: "familia", section: "abroad", chip: "tabAbroad" },
    power: { dest: "mas", section: "power", chip: "tabPower" },
    admin: { dest: "mas", section: "admin", chip: "tabAdmin" },
  };
  const DESTS = { inicio: ["subInicio", "navInicio", "shop"], casa: ["subCasa", "navCasa", "lights"],
    familia: ["subFamilia", "navFamilia", "menu"], mas: ["subMas", "navMas", "power"] };
  const lastView = { inicio: "shop", casa: "lights", familia: "menu", mas: "power" };
  function tab(which) {
    if (!VIEWS[which]) which = "shop"; // pestaña guardada de una versión anterior
    const v = VIEWS[which];
    lastView[v.dest] = which;
    for (const [name, view] of Object.entries(VIEWS)) {
      $(view.section).classList.toggle("hidden", view.section !== v.section);
      $(view.chip).setAttribute("aria-selected", String(name === which));
    }
    for (const [dest, [sub, nav]] of Object.entries(DESTS)) {
      $(sub).classList.toggle("hidden", dest !== v.dest);
      if (dest === v.dest) $(nav).setAttribute("aria-current", "page"); else $(nav).removeAttribute("aria-current");
    }
    $("warns").classList.toggle("hidden", v.dest !== "inicio"); // avisos en Inicio
    $("frecuentes").classList.toggle("hidden", v.dest !== "inicio");
    $("notesTitle").textContent = which === "errands" ? "Recados" : "Notas";
    $("notesHint").classList.toggle("hidden", which !== "errands");
    store.set("tab", which);
    if (which === "power") loadPower();
    if (which === "chores") loadChores();
    if (which === "menu") loadMenu();
    if (which === "house") { loadHouse(); loadPresence(); }
    if (which === "abroad") loadAbroad();
    if (which === "admin") loadVacation();
    if (which === "shop") loadReceipts();
    if (which === "lights") openLights();
  }
  let tabTouched = false, guestMode = false;
  for (const [name, view] of Object.entries(VIEWS)) $(view.chip).addEventListener("click", () => { tabTouched = true; tab(name); });
  document.querySelectorAll("[data-dest]").forEach((b) => b.addEventListener("click", () => { tabTouched = true; tab(lastView[b.dataset.dest] || DESTS[b.dataset.dest][2]); }));
  document.querySelectorAll("[data-go]").forEach((b) => b.addEventListener("click", () => { tabTouched = true; tab(b.dataset.go); }));
  $("whoAdmin").addEventListener("click", () => $("who").click());

  // ---------- Tele: la orden pasa por el servidor a la tablet de la cocina ----------
  const tvWait = new Map();
  async function tvSend(action, arg, btn) {
    if (btn) btn.disabled = true;
    $("tvState").textContent = "Enviando…";
    try {
      const j = await api("/api/tv", { method: "POST", body: { action, arg: arg || "" } });
      const t = setTimeout(() => { tvWait.delete(j.id); $("tvState").textContent = "No llegó respuesta de las luces. Revisa que tengan conexión."; if (btn) btn.disabled = false; }, 15000);
      tvWait.set(j.id, (ok, msg) => { clearTimeout(t); $("tvState").textContent = ok ? "Listo." : "No se pudo: " + (msg || "la TV Box no responde"); if (btn) btn.disabled = false; });
    } catch (err) { $("tvState").textContent = "No se pudo enviar: " + (err.message || "error"); if (btn) btn.disabled = false; }
  }
  document.querySelectorAll("[data-tv]").forEach((b) => b.addEventListener("click", () => tvSend(b.dataset.tv, b.dataset.arg, b)));
  $("tvSearch").addEventListener("submit", (e) => { e.preventDefault(); const q = $("tvQ").value.trim(); if (q) { tvSend($("tvYt").checked ? "ytsearch" : "search", q); $("tvQ").value = ""; $("tvQ").blur(); } });
  // ---------- Luces diferidas: el código de Luces solo se pide al abrir esa vista ----------
  // (rooms.css + devstate + roomsview + usagechart + movil-luces, con ?v=VERSION del HTML)
  function assetUrl(path) {
    const m = document.querySelector('meta[name="nexus-assets"]');
    return m && m.content ? path + "?v=" + m.content : path;
  }
  let lucesPromise = null;
  function loadAsset(tag, path) {
    return new Promise((resolve, reject) => {
      const n = document.createElement(tag);
      n.onload = resolve; n.onerror = () => reject(new Error(path));
      if (tag === "link") { n.rel = "stylesheet"; n.href = assetUrl(path); } else n.src = assetUrl(path);
      document.head.append(n);
    });
  }
  async function openLights() {
    if (!lucesPromise) {
      lucesPromise = (async () => {
        await loadAsset("link", "css/rooms.css");
        await loadAsset("script", "js/devstate.js");
        await loadAsset("script", "js/roomsview.js");
        await loadAsset("script", "js/usagechart.js");
        await loadAsset("script", "js/movil-luces.js");
      })();
    }
    try { await lucesPromise; await window.NexusMovilLuces.open({ api, el, flash }); }
    catch { lucesPromise = null; $("ltState").textContent = "No se pudieron cargar las luces. Revisa la conexión y vuelve a abrir Luces."; }
  }

  // La pestaña guardada se aplica tras saber si es invitado (abajo, con /api/config):
  // un invitado con Luces guardado no debe cargar Luces ni pedir datos de familia.

  // ---------- Avisos de SMHI (amarillo, naranja o rojo en tu zona) ----------
  const LEVEL_ES = { yellow: "amarillo", orange: "naranja", red: "rojo" };
  function wTime(iso) {
    const d = new Date(iso), k = (x) => x.toLocaleDateString("en-CA", { timeZone: "Europe/Stockholm" });
    const hm = d.toLocaleTimeString("es-CL", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Europe/Stockholm" });
    const diff = Math.round((Date.parse(k(d)) - Date.parse(k(new Date()))) / 86400000);
    return (diff === 0 ? "hoy " : diff === 1 ? "mañana " : d.toLocaleDateString("es-CL", { weekday: "long", timeZone: "Europe/Stockholm" }) + " ") + hm;
  }
  async function loadWarns() {
    let list;
    try { list = (await api("/api/warnings")).warnings || []; } catch { return; }
    $("warns").replaceChildren(...list.map((w) => {
      const d = document.createElement("details"); d.className = "warn " + w.level;
      const s = document.createElement("summary"), when = document.createElement("span");
      s.append("Aviso " + (LEVEL_ES[w.level] || "") + ": " + w.event);
      when.className = "w-when";
      when.textContent = (Date.parse(w.start) <= Date.now() ? "Ya ha empezado" : "Desde " + wTime(w.start)) + (w.end ? " · hasta " + wTime(w.end) : "");
      const box = document.createElement("div"); box.append(when);
      s.append(box); d.append(s);
      if (w.happens) { const p = document.createElement("p"); p.textContent = w.happens; d.append(p); }
      if (w.affect && w.affect.length) { const ul = document.createElement("ul"); for (const t of w.affect) { const li = document.createElement("li"); li.textContent = t; ul.append(li); } d.append(ul); }
      const src = document.createElement("p"); src.className = "w-src"; src.textContent = "Fuente: SMHI · " + (w.area || ""); d.append(src);
      return d;
    }));
  }
  loadWarns();
  setInterval(loadWarns, 15 * 60 * 1000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) loadWarns(); });

  let lastLoadAt = 0;
  async function load() {
    lastLoadAt = Date.now();
    try {
      const [s, n] = await Promise.all([api("/api/shopping"), api("/api/notes")]);
      renderShop(s.items); renderSug(s.suggest); if (!player && !rec) renderNotes(n.notes);
    } catch (e) { if (e.message !== "auth") $("status").textContent = "Sin conexión"; }
  }
  // La familia viene de la configuración del servidor
  api("/api/config").then((c) => {
    if (c.scope === "guest") {
      guestMode = true;
      $("app").classList.add("guest"); // CSS: sin barra inferior, frecuentes ni otros destinos
      for (const id of ["tabChores", "tabPower", "tabMenu", "tabHouse", "tabTv", "tabLights", "tabErrands", "tabAbroad", "tabAdmin", "recBtn", "recHint", "rcSec", "whenHomeWrap"]) $(id).classList.add("hidden");
      if (!["shop", "notes"].includes(store.get("tab"))) tab("shop");
      const note = el("p", "guest-note", "Estás como invitado: puedes usar la lista de compras y dejar notas.");
      $("app").prepend(note);
    }
    PEOPLE = c.family || [];
    for (const name of PEOPLE) $("noteTo").append(new Option(name, name));
    renderWho();
  }).catch(() => {}).finally(() => {
    if (!tabTouched) tab(guestMode ? "shop" : store.get("tab") || "shop");
    else if (guestMode && !["shop", "notes"].includes(store.get("tab"))) tab("shop");
  });
  load();
  // Polling de respaldo: con WebSocket sano los cambios llegan en vivo y solo se
  // revisa cada 90 s; si el WebSocket está caído, cada 15 s como antes.
  setInterval(() => {
    if (document.visibilityState !== "visible") return;
    const liveOk = !!(live && live.readyState === 1);
    if (!liveOk || Date.now() - lastLoadAt >= 90000) load();
  }, 15000);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") load(); });
})();
