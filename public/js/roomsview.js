// NEXUS Home - vista «Habitaciones»: una tarjeta por habitación y un mosaico por aparato.
// La misma vista en la tablet (hoja Luces y Casa) y en el celular. Usa devstate.js para el estado,
// los candados, «todas» y «mantener presionado»; cada pantalla aporta un «adaptador» que sabe
// mandar las órdenes (la tablet habla directo con los aparatos; el celular pasa por el servidor).
//
// Adaptador: {
//   devices(): aparatos { id, kind, name, room?, on, brightness, ct, power, connectivity|off, lastSeenAt }
//   roomOf(d)?: habitación del aparato (si no, d.room)
//   locks: DS.SectorLocks compartido con el plano
//   send(cmd): Promise — { ids, on } | { ids, brightness|ct, stay: true }
//   retry(id): Promise<{ ok, msg }> — mensaje honesto de lo que se hizo
//   retryLabel?: texto del botón («Reintentar» / «Volver a consultar»)
//   note(d)?: texto extra (p. ej. «0,12 kr este mes»)
//   subscribe(fn): avisa cuando cambian los datos; fn() devuelve false si la vista ya no está
// }
(function () {
  "use strict";
  const DS = window.NexusDevState;
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const svg = (body, cls) => `<svg class="${cls || ""}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  const LOCK = svg('<rect x="5.5" y="10.5" width="13" height="10" rx="2"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5"/>');
  const UNLOCK = svg('<rect x="5.5" y="10.5" width="13" height="10" rx="2"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 6.8-1.2"/>');
  const BULB = svg('<path d="M9 18h6M10 21h4"/><path d="M12 3a6 6 0 0 0-3.6 10.8c.6.5 1 1.2 1 2V16h5.2v-.2c0-.8.4-1.5 1-2A6 6 0 0 0 12 3Z"/>');
  const PLUG = svg('<path d="M9 3v5M15 3v5"/><path d="M6.5 8h11v3a5.5 5.5 0 0 1-11 0V8Z"/><path d="M12 16.5V21"/>');
  const HOLD_MS = 600;
  const warmPct = (ct) => Math.round((6500 - Number(ct)) / 38);

  function mount(root, A, opts) {
    const o = opts || {};
    const roomOf = A.roomOf || ((d) => d.room || "");
    const keyOf = (d) => DS.sectorOf(d, roomOf);
    const locks = A.locks;
    const st = { overlay: new Map(), holding: false, sliding: false, dirty: false, msgUntil: 0, notice: null };
    const wrap = el("div", "rv" + (o.className ? " " + o.className : ""));
    const top = el("div", "rv-top");
    const status = el("p", "rv-status"); status.setAttribute("role", "status"); status.setAttribute("aria-live", "polite");
    const note = el("div", "rv-note"); note.setAttribute("role", "status"); note.setAttribute("aria-live", "polite"); note.hidden = true;
    const cards = el("div", "rv-cards");
    wrap.append(top, status, note, cards);
    root.replaceChildren(wrap);

    // Aparatos con el cambio optimista encima (se quita al confirmarse o si la orden falla)
    function devs() {
      const now = Date.now();
      return A.devices().map((d) => {
        const x = st.overlay.get(d.id);
        if (!x) return d;
        if (now > x.until || (x.sent && !!d.on === x.on)) { st.overlay.delete(d.id); return d; }
        return { ...d, on: x.on };
      });
    }
    const sectorName = (k, groups) => k === DS.PLUGS ? "Enchufes" : ((groups || DS.groupRooms(A.devices(), roomOf)).find((g) => g.key === k) || {}).name || "Ese sector";
    const say = (msg) => { status.textContent = msg; st.msgUntil = Date.now() + 6000; };
    const lockedMsg = (k) => k === DS.PLUGS
      ? "Los enchufes están bloqueados. Mantén presionado su candado o un enchufe para desbloquearlos 30 s."
      : `${sectorName(k)} está bloqueado. Mantén presionado su candado, la tarjeta o una luz para desbloquearlo 30 s.`;
    function unlock(k) {
      locks.unlock(k);
      if (navigator.vibrate) { try { navigator.vibrate(15); } catch { /* */ } }
      say(k === DS.PLUGS ? "Enchufes: desbloqueados 30 s." : `${sectorName(k)}: desbloqueado 30 s.`);
    }
    // Progreso del «mantener»: mientras dura no se redibuja (se perdería el anillo)
    const progress = (node) => (on) => {
      st.holding = on; node.classList.toggle("holding", on);
      if (!on && st.dirty) setTimeout(render, 0);
    };

    function send(list, cmd, what) {
      const ids = list.map((d) => d.id);
      if (typeof cmd.on === "boolean") for (const d of list) st.overlay.set(d.id, { on: cmd.on, until: Date.now() + 12000, sent: false });
      render();
      return Promise.resolve().then(() => A.send({ ids, ...cmd })).then((r) => {
        // settled: el adaptador ya dejó los datos como quedaron (p. ej. la tablet con fallos parciales)
        for (const id of ids) { if (r && r.settled) st.overlay.delete(id); else { const x = st.overlay.get(id); if (x) x.sent = true; } }
        if (r && r.msg) say(r.msg);
        render();
      }).catch((e) => {
        for (const id of ids) st.overlay.delete(id); // vuelve a como estaba
        say(`${what}: ${(e && e.message) || "no se pudo"}`);
        render();
      });
    }

    function tapDevice(d) {
      const v = DS.view(d);
      if (v.connectivity === "offline") return showOffline(d);
      const k = keyOf(d);
      if (locks.isLocked(k)) return say(lockedMsg(k));
      locks.touch(k);
      send([d], { on: !v.isOn }, d.name || "El aparato");
    }
    function toggleRoom(g) {
      if (locks.isLocked(g.key)) return say(lockedMsg(g.key));
      locks.touch(g.key);
      const ok = devs().filter((d) => keyOf(d) === g.key && DS.connectivityOf(d) === "online");
      if (!ok.length) return say(`Ninguna luz de ${g.name} responde ahora.`);
      send(ok, { on: !ok.some((d) => DS.view(d).isOn) }, g.name);
    }
    function bulk(on) {
      const list = DS.bulkTargets(devs(), keyOf, (k) => locks.isLocked(k));
      if (!list.length) return say("Desbloquea primero las habitaciones que quieras cambiar. «Todas» solo usa luces en línea; los enchufes van de a uno.");
      new Set(list.map(keyOf)).forEach((k) => locks.touch(k));
      send(list, { on }, on ? "Prender todas" : "Apagar todas");
    }

    // Aviso de aparato sin conexión; el adaptador dice con honestidad qué hizo al reintentar
    function showOffline(d) {
      const name = d.name || (d.kind === "plug" ? "El enchufe" : "La luz");
      const msg = el("span", "rv-note-txt", DS.offlineMessage(name));
      const seen = DS.seenText(d);
      if (seen) msg.textContent += ` ${seen.charAt(0).toUpperCase() + seen.slice(1)}.`;
      const again = el("button", "rv-btn", A.retryLabel || "Reintentar"); again.type = "button";
      const close = el("button", "rv-btn ghost", "Cerrar"); close.type = "button";
      again.addEventListener("click", async () => {
        again.disabled = true; again.textContent = "Consultando…";
        let r; try { r = await A.retry(d.id); } catch (e) { r = { ok: false, msg: e.message }; }
        again.disabled = false; again.textContent = A.retryLabel || "Reintentar";
        msg.textContent = r.msg || (r.ok ? `${name} volvió a responder.` : `${name} sigue sin responder.`);
        if (r.ok) setTimeout(() => { note.hidden = true; }, 2500);
        render();
      });
      close.addEventListener("click", () => { note.hidden = true; });
      note.replaceChildren(el("span", "rv-note-dot"), msg, again, close);
      note.hidden = false;
      again.focus({ preventScroll: true });
    }

    function lockButton(g, shut) {
      const b = el("div", "rv-lock" + (shut ? "" : " open"));
      b.tabIndex = 0; b.setAttribute("role", "button"); b.dataset.fk = "l:" + g.key;
      const pl = g.plug ? "s" : "";
      b.setAttribute("aria-label", shut ? `${g.name}: bloqueado${pl}. Mantén presionado o pulsa L para desbloquear 30 segundos` : `${g.name}: desbloqueado${pl}. Toca para bloquear`);
      b.innerHTML = (shut ? LOCK : UNLOCK) + '<i class="rv-ring" aria-hidden="true"></i>';
      DS.pressable(b, { ms: HOLD_MS, onProgress: progress(b), onHold: () => unlock(g.key),
        onTap: (e) => { if (!locks.isLocked(g.key)) { locks.lock(g.key); say(g.plug ? "Enchufes: bloqueados." : `${g.name}: bloqueado.`); } else if (e.type === "keydown") unlock(g.key); else say(lockedMsg(g.key)); } });
      return b;
    }

    function tile(d, g, shut) {
      const v = DS.view(d);
      const full = String(d.name || "").trim();
      const short = !g.plug && full && DS.fold(full).startsWith(DS.fold(g.name)) ? full.slice(g.name.length).trim() || full : full || (g.plug ? "Enchufe" : "Luz");
      let state = v.text;
      if (v.isOn && !g.plug && d.brightness) state += ` · ${d.brightness}\u00a0%`;
      if (v.isOn && g.plug && d.power != null) state += ` · ${Math.round(d.power || 0)}\u00a0W`;
      const seen = DS.seenText(d);
      const t = el("div", "rv-tile " + v.cls + (v.isOn ? " on" : "") + (shut ? " locked" : "") + (g.plug ? " plug" : ""));
      t.tabIndex = 0; t.setAttribute("role", "button"); t.dataset.fk = "t:" + d.id; t.dataset.id = d.id;
      if (v.connectivity !== "offline") t.setAttribute("aria-pressed", String(v.isOn));
      t.setAttribute("aria-label", `${full || short}, ${v.text}${seen ? ", " + seen : ""}${shut ? ", bloqueado" : ""}`);
      const ic = el("span", "rv-ic"); ic.innerHTML = g.plug ? PLUG : BULB;
      const badge = el("span", "rv-badge"); badge.setAttribute("aria-hidden", "true");
      if (v.connectivity === "offline") badge.textContent = "!";
      const extra = A.note ? A.note(d) : "";
      t.append(ic, badge, el("span", "rv-tname", short), el("span", "rv-tstate", state));
      if (seen) t.append(el("span", "rv-tseen", seen));
      else if (extra) t.append(el("span", "rv-tseen", extra));
      t.insertAdjacentHTML("beforeend", '<i class="rv-ring" aria-hidden="true"></i>');
      DS.pressable(t, { ms: HOLD_MS, onProgress: progress(t), onHold: () => unlock(g.key), onTap: () => tapDevice(d) });
      return t;
    }

    // Brillo y tono de la habitación: solo para las luces prendidas y en línea (ajustar no prende ninguna)
    function sliders(g, list, shut) {
      const lit = list.filter((d) => DS.view(d).isOn && DS.connectivityOf(d) === "online");
      const ref = lit[0] || list[0] || {};
      const box = el("div", "rv-sliders" + (lit.length && !shut ? "" : " idle"));
      const one = (label, end, attrs, key) => {
        const w = el("label", "rv-sl");
        const i = document.createElement("input");
        Object.assign(i, { type: "range", ...attrs });
        i.dataset.fk = key + ":" + g.key;
        const val = el("b", "rv-val");
        const paint = () => { const t = key === "ct" ? warmPct(i.value) + "\u00a0% cálida" : i.value + "\u00a0%"; val.textContent = t; i.setAttribute("aria-valuetext", t); };
        i.setAttribute("aria-label", (key === "ct" ? "Tono " : "Brillo ") + g.name);
        i.addEventListener("pointerdown", () => { st.sliding = true; });
        i.addEventListener("input", () => { paint(); locks.touch(g.key); });
        i.addEventListener("change", () => {
          st.sliding = false;
          const now = list.filter((d) => DS.view(d).isOn && DS.connectivityOf(d) === "online");
          if (now.length) send(now, { [key]: Number(i.value), stay: true }, g.name);
          else render();
        });
        i.addEventListener("blur", () => { if (st.sliding) { st.sliding = false; if (st.dirty) render(); } });
        paint();
        if (!lit.length || shut) { i.disabled = true; val.textContent = "—"; }
        w.append(el("span", "rv-sl-l", label), i);
        if (end) w.append(el("span", "rv-sl-l", end));
        w.append(val);
        return w;
      };
      box.append(one("Brillo", "", { min: 1, max: 100, value: ref.brightness || 100 }, "brightness"),
        one("Cálida", "Fría", { min: 2700, max: 6500, step: 100, value: ref.ct || 2700 }, "ct"));
      if (!lit.length) box.append(el("small", "rv-idle", "Prende una luz para ajustar el brillo y el tono."));
      else if (shut) box.append(el("small", "rv-idle", "Desbloquea la habitación para ajustar."));
      return box;
    }

    function card(g) {
      const shut = locks.isLocked(g.key);
      const sum = DS.roomSummary(g.devices, g.plug);
      const c = el("section", "rv-card" + (shut ? " locked" : " open") + (g.plug ? " plug" : "") + (sum.on ? " lit" : ""));
      c.style.setProperty("--zc", g.color);
      c.setAttribute("aria-label", `${g.name}: ${sum.text}${shut ? ", bloqueado" : ", desbloqueado"}${g.plug ? "s" : ""}`);
      const head = el("div", "rv-head");
      const title = el("div", "rv-title");
      title.append(el("h3", "", g.name), el("p", "rv-sum", sum.text));
      head.append(title);
      if (!g.plug && g.devices.length > 1) {
        const anyOn = g.devices.some((d) => DS.view(d).isOn);
        const tg = el("button", "rv-btn small" + (anyOn || shut ? "" : " primary") + (shut ? " muted" : ""), anyOn ? "Apagar" : "Prender");
        tg.type = "button"; tg.dataset.fk = "r:" + g.key;
        tg.setAttribute("aria-label", `${anyOn ? "Apagar" : "Prender"} ${g.name}${shut ? " (bloqueado)" : ""}`);
        tg.addEventListener("click", (e) => { e.stopPropagation(); toggleRoom(g); });
        head.append(tg);
      }
      head.append(lockButton(g, shut));
      const tiles = el("div", "rv-tiles");
      for (const d of g.devices) tiles.append(tile(d, g, shut));
      c.append(head, tiles);
      if (!g.plug) c.append(sliders(g, g.devices, shut));
      else c.append(el("small", "rv-idle", "Los enchufes van de a uno (pueden tener el refrigerador o el computador)."));
      // Mantener presionada la tarjeta también desbloquea; un toque en una tarjeta bloqueada explica cómo
      // El botón Prender/Apagar y los sliders son de ellos: mantenerlos no desbloquea la tarjeta
      DS.pressable(c, { ms: HOLD_MS, onProgress: progress(c), onHold: () => unlock(g.key),
        ignore: (e) => DS.fromControl(e, c),
        onTap: () => { if (locks.isLocked(g.key)) say(lockedMsg(g.key)); } });
      return c;
    }

    function paintTop(groups) {
      const list = DS.bulkTargets(devs(), keyOf, (k) => locks.isLocked(k));
      const n = list.length;
      const on = el("button", "rv-btn primary", "Prender todas" + (n ? ` (${n})` : "")); on.type = "button"; on.dataset.fk = "b:on";
      const off = el("button", "rv-btn", "Apagar todas" + (n ? ` (${n})` : "")); off.type = "button"; off.dataset.fk = "b:off";
      on.addEventListener("click", () => bulk(true)); off.addEventListener("click", () => bulk(false));
      if (!n) { on.classList.add("muted"); off.classList.add("muted"); }
      const keys = groups.map((g) => g.key);
      const someLocked = keys.some((k) => locks.isLocked(k));
      const all = el("button", "rv-btn ghost small", someLocked ? "Desbloquear todo" : "Bloquear todo"); all.type = "button"; all.dataset.fk = "b:all";
      all.addEventListener("click", () => { if (someLocked) { locks.unlockAll(keys); say("Todo desbloqueado 30 s."); } else { locks.lockAll(); say("Todo bloqueado."); } });
      top.replaceChildren(on, off, all);
    }

    function render() {
      if (!wrap.isConnected && st.mounted) return false;
      if (st.holding || st.sliding) { st.dirty = true; return; }
      st.dirty = false;
      // Clave visible (tablet): si solo cambiaron W/lastSeenAt no se rehacen las tarjetas;
      // los W del enchufe se actualizan en el sitio.
      const TK = window.NexusTablet;
      if (TK) {
        const key = TK.roomsKey(devs(), roomOf, locks.openKeys(), A.note || null);
        if (st.mounted && key === st.key) {
          for (const d of devs()) {
            if (d.kind !== "plug" || !d.on) continue;
            const tileEl = cards.querySelector(`[data-id="${CSS.escape(d.id)}"] .rv-tstate`);
            if (tileEl) { const v = DS.view(d); tileEl.textContent = v.text + (d.power != null ? ` · ${Math.round(d.power || 0)}\u00a0W` : ""); }
          }
          return;
        }
        st.key = key;
      }
      const fk = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.fk : null;
      const groups = DS.groupRooms(devs(), roomOf);
      paintTop(groups);
      if (Date.now() > st.msgUntil) {
        const open = locks.openKeys().map((k) => sectorName(k, groups));
        status.textContent = !groups.length ? (o.empty || "Todavía no hay luces.")
          : open.length ? `Desbloqueado: ${open.join(", ")}. Se bloquea solo tras 30 s sin usarlo.`
            : "Mantén presionado el candado, la tarjeta o una luz para desbloquear esa habitación 30 s.";
      }
      cards.replaceChildren(...groups.map(card));
      if (fk) { const back = wrap.querySelector(`[data-fk="${CSS.escape(fk)}"]`); if (back) back.focus({ preventScroll: true }); }
      st.mounted = true;
    }

    A.subscribe(() => render());
    const unsub = locks.subscribe(() => { if (render() === false) unsub(); });
    render();
    return { render, say };
  }

  // Adaptador por el servidor: celular, y tablet sin la app (sin puente Android).
  // api(path, opts) es la función de cada página. live: el celular avisa con onLive(msg) lo que llega en vivo.
  function serverAdapter(cfg) {
    const subs = [];
    const waits = new Map();
    let bulbs = [], energy = null, schedules = [];
    const emit = () => { for (let i = subs.length - 1; i >= 0; i--) if (subs[i]() === false) subs.splice(i, 1); };
    const set = (j) => {
      if (Array.isArray(j.bulbs)) bulbs = j.bulbs;
      if (j.energy !== undefined) energy = j.energy;
      if (Array.isArray(j.schedules)) schedules = j.schedules;
      emit();
      if (cfg.onData) cfg.onData({ bulbs, energy, schedules });
    };
    const refresh = () => cfg.api("/api/lights").then((j) => { set(j); return j; });
    const fmt = (x) => Number(x || 0).toFixed(2).replace(".", ",");
    return {
      locks: cfg.locks || DS.SectorLocks({ ttl: 30000 }),
      devices: () => bulbs,
      roomOf: (d) => d.room || "",
      retryLabel: "Volver a consultar",
      refresh,
      state: () => ({ bulbs, energy, schedules }),
      note: (d) => (energy && energy.bulbs && energy.bulbs[d.id] ? `${fmt(energy.bulbs[d.id].kr)} kr este mes` : ""),
      subscribe: (fn) => { subs.push(fn); },
      // Lo que llega en vivo (lightsstate): estado nuevo y respuesta a una orden
      onLive(msg) {
        if (!msg || msg.type !== "lightsstate") return;
        if (msg.id && waits.has(msg.id)) { waits.get(msg.id)(msg); waits.delete(msg.id); }
        if (Array.isArray(msg.bulbs)) set(msg);
      },
      async send(cmd) {
        const j = await cfg.api("/api/lights", { method: "POST", body: cmd });
        if (j.done) { if (Array.isArray(j.bulbs)) set({ bulbs: j.bulbs }); return { msg: j.msg ? "Listo, pero " + j.msg + "." : "" }; }
        // Página sin conexión en vivo: no hay respuesta que esperar; se vuelve a pedir el estado
        if (cfg.noLive) {
          setTimeout(() => refresh().catch(() => {}), 2500);
          setTimeout(() => refresh().catch(() => {}), 6000);
          return { msg: "Orden enviada. El estado se actualiza en unos segundos." };
        }
        // Respuesta de la tablet (o de la nube) por la conexión en vivo; si no llega, se pide el estado
        return new Promise((resolve, reject) => {
          const slow = setTimeout(() => refresh().catch(() => {}), 4000);
          const t = setTimeout(() => { waits.delete(j.id); clearTimeout(slow); refresh().catch(() => {}); reject(new Error("no llegó respuesta. Revisa que tengan conexión")); }, cfg.timeout || 15000);
          waits.set(j.id, (m) => { clearTimeout(t); clearTimeout(slow); if (m.ok) resolve({ msg: m.msg ? "Listo, pero " + m.msg + "." : "" }); else { refresh().catch(() => {}); reject(new Error(m.msg || "no responde")); } });
        });
      },
      // Desde aquí no se puede hablar con el aparato: se vuelve a pedir el estado al servidor
      async retry(id) {
        const j = await refresh();
        const d = (j.bulbs || []).find((x) => x.id === id) || {};
        const name = d.name || "El aparato";
        const online = DS.connectivityOf(d) === "online";
        return online
          ? { ok: true, msg: `Pedí de nuevo el estado: ${name} responde.` }
          : { ok: false, msg: `Pedí de nuevo el estado al servidor y ${name} sigue sin responder. Revisa el interruptor de pared o el Wi-Fi.` };
      },
    };
  }

  window.NexusRooms = { mount, serverAdapter };
})();
