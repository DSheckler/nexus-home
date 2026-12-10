// Gráfico interactivo del consumo de luces y enchufes Shelly (tablet y celular).
// Datos: GET /api/lights/history → { devices, days, hours, hoursPrev }.
// Una sola serie (un color): los equipos se distinguen por su nombre, nunca solo por color.
(function () {
  const NS = "http://www.w3.org/2000/svg";
  const sv = (tag, attrs) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); return e; };
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const num = (x, d) => Number(x || 0).toLocaleString("es-CL", { minimumFractionDigits: d, maximumFractionDigits: d });
  const kwhTxt = (x) => x >= 10 ? num(x, 1) + " kWh" : x >= 1 ? num(x, 2) + " kWh" : x >= 0.1 ? num(x, 3) + " kWh" : num(x * 1000, x * 1000 >= 10 ? 0 : 1) + " Wh";
  const krTxt = (x) => (x >= 10 ? num(x, 0) : num(x, 2)) + " kr";
  const DOW = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];
  const dayLbl = (iso) => { const d = new Date(iso + "T12:00:00"); return `${DOW[d.getDay()]} ${d.getDate()}`; };

  let css = false;
  function addCss() {
    if (css) return; css = true;
    const s = document.createElement("style");
    s.textContent = `
.uc { --uc-bar: #3e6fd8; --uc-ink: var(--text, #172234); --uc-muted: var(--muted, #6b7385); --uc-line: rgba(128,128,128,.22); font-variant-numeric: tabular-nums; }
.uc-filters { display: flex; flex-wrap: wrap; gap: .5em; margin-bottom: .8em; }
.uc-seg { display: inline-flex; border: 1px solid var(--uc-line); border-radius: 2em; padding: .2em; background: transparent; }
.uc-seg button { font: inherit; font-size: .92em; border: 0; background: none; color: var(--uc-ink); opacity: .75; padding: .45em .95em; border-radius: 2em; min-height: 2.6em; cursor: pointer; }
.uc-seg button[aria-pressed="true"] { background: var(--uc-bar); color: #fff; font-weight: 600; opacity: 1; }
.uc-head { display: flex; align-items: baseline; justify-content: space-between; gap: 1em; flex-wrap: wrap; }
.uc-title { font-weight: 600; color: var(--uc-ink); }
.uc-total { color: var(--uc-muted); }
.uc-total b { color: var(--uc-ink); font-size: 1.25em; }
.uc-chart { position: relative; margin-top: .6em; }
.uc-chart svg { width: 100%; height: auto; display: block; overflow: visible; }
.uc-grid { stroke: var(--uc-line); stroke-width: 1; }
.uc-axis { fill: var(--uc-muted); font-size: 11px; font-family: inherit; }
.uc-bar { fill: var(--uc-bar); }
.uc-col:hover .uc-bar, .uc-col:focus .uc-bar, .uc-col.sel .uc-bar { fill: #2b55b5; }
.uc-col { cursor: pointer; outline: none; }
.uc-col .uc-hit { fill: transparent; }
.uc-col.sel .uc-hit { fill: rgba(62,111,216,.08); }
.uc-tip { color: #172234; position: absolute; pointer-events: none; background: #fff; border: 1px solid var(--uc-line); border-radius: .6em; padding: .4em .7em; box-shadow: 0 .3em 1em rgba(0,0,0,.12); white-space: nowrap; font-size: .9em; transform: translate(-50%, -110%); }
.uc-tip b { display: block; color: #172234; }
.uc-tip span { color: #5b6476; }
.uc-detail { margin-top: .6em; min-height: 1.4em; color: var(--uc-muted); font-size: .92em; }
.uc-detail b { color: var(--uc-ink); }
.uc-sub { margin: 1.2em 0 .4em; font-weight: 600; color: var(--uc-ink); }
.uc-list { list-style: none; margin: 0; padding: 0; }
.uc-row { display: grid; grid-template-columns: minmax(7em, 1.2fr) 2fr auto; align-items: center; gap: .7em; padding: .45em .3em; border-radius: .5em; cursor: pointer; }
.uc-row:hover, .uc-row:focus { background: rgba(62,111,216,.06); outline: none; }
.uc-row.sel { background: rgba(62,111,216,.12); }
.uc-row .n { color: var(--uc-ink); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.uc-row .n small { display: block; color: var(--uc-muted); font-size: .8em; }
.uc-track { height: .7em; background: var(--uc-line); border-radius: .35em; overflow: hidden; }
.uc-track i { display: block; height: 100%; background: var(--uc-bar); border-radius: .35em; }
.uc-row .v { text-align: right; color: var(--uc-ink); font-size: .92em; }
.uc-row .v small { display: block; color: var(--uc-muted); }
.uc-empty { color: var(--uc-muted); padding: 1em 0; }
.uc-note { color: var(--uc-muted); font-size: .85em; margin-top: .8em; }
@media (prefers-reduced-motion: no-preference) { .uc-bar { transition: fill .12s; } }
`;
    document.head.append(s);
  }

  // container: elemento donde dibujar; load: () => Promise<historia>
  function mount(container, load) {
    addCss();
    const st = { range: "today", kind: "all", device: null, data: null, sel: null };
    const root = el("div", "uc");
    const filters = el("div", "uc-filters");
    const seg = (opts, key) => {
      const w = el("div", "uc-seg"); w.setAttribute("role", "group");
      for (const [v, t] of opts) {
        const b = el("button", "", t); b.type = "button"; b.dataset.v = v;
        b.addEventListener("click", () => { st[key] = v; st.sel = null; if (key === "kind") st.device = null; draw(); });
        w.append(b);
      }
      return w;
    };
    const segRange = seg([["today", "Hoy"], ["yesterday", "Ayer"], ["days", "30 días"]], "range");
    const segKind = seg([["all", "Todo"], ["light", "Luces"], ["plug", "Enchufes"]], "kind");
    filters.append(segRange, segKind);
    const head = el("div", "uc-head"), title = el("div", "uc-title"), total = el("div", "uc-total");
    head.append(title, total);
    const chart = el("div", "uc-chart"), tip = el("div", "uc-tip"); tip.hidden = true;
    const detail = el("div", "uc-detail");
    const sub = el("div", "uc-sub", "Por equipo");
    const list = el("ul", "uc-list");
    const note = el("p", "uc-note");
    root.append(filters, head, chart, detail, sub, list, note);
    container.replaceChildren(root, el("div", "uc-empty", "Cargando el consumo…"));

    const devName = (id) => { const d = st.data.devices.find((x) => x.id === id); return d ? d.name : "Equipo"; };
    const devKind = (id) => { const d = st.data.devices.find((x) => x.id === id); return d ? d.kind : "light"; };
    const pass = (id) => (st.kind === "all" || devKind(id) === st.kind) && (!st.device || st.device === id);

    // Barras del rango elegido: [{ label, long, kwh, by: {id: kwh} }]
    function series() {
      const D = st.data;
      if (st.range === "days") {
        const out = [];
        const end = new Date(); end.setHours(12, 0, 0, 0);
        const map = new Map(D.days.map((d) => [d.date, d]));
        for (let i = 29; i >= 0; i--) {
          const t = new Date(end); t.setDate(end.getDate() - i);
          const iso = t.toLocaleDateString("en-CA", { timeZone: "Europe/Stockholm" });
          const d = map.get(iso);
          const by = {}; let kwh = 0;
          if (d) for (const [id, v] of Object.entries(d.by)) if (pass(id)) { by[id] = v; kwh += v; }
          const krPer = d && d.kwh ? d.kr / d.kwh : (D.price || 0);
          out.push({ label: String(t.getDate()), long: dayLbl(iso), kwh, kr: kwh * krPer, by, iso });
        }
        return out;
      }
      const H = st.range === "today" ? D.hours : D.hoursPrev;
      const price = D.price || 0;
      return Array.from({ length: 24 }, (_, h) => {
        const by = {}; let kwh = 0;
        if (H) for (const [id, arr] of Object.entries(H.by)) if (pass(id) && arr[h]) { by[id] = arr[h]; kwh += arr[h]; }
        return { label: String(h).padStart(2, "0"), long: `${String(h).padStart(2, "0")}:00–${String((h + 1) % 24).padStart(2, "0")}:00`, kwh, kr: kwh * price, by };
      });
    }

    function draw() {
      if (!st.data) return;
      for (const b of segRange.children) b.setAttribute("aria-pressed", String(b.dataset.v === st.range));
      for (const b of segKind.children) b.setAttribute("aria-pressed", String(b.dataset.v === st.kind));
      const S = series();
      const sum = S.reduce((t, x) => t + x.kwh, 0), sumKr = S.reduce((t, x) => t + x.kr, 0);
      const what = st.device ? devName(st.device) : st.kind === "light" ? "luces" : st.kind === "plug" ? "enchufes" : "luces y enchufes";
      title.textContent = (st.range === "days" ? "kWh por día, últimos 30 días" : `kWh por hora, ${st.range === "today" ? "hoy" : "ayer"}`) + ` · ${what}`;
      total.replaceChildren(el("b", "", kwhTxt(sum)), document.createTextNode(` · ~${krTxt(sumKr)}`));

      // Gráfico de barras (SVG)
      const W = 640, Hh = 200, padL = 40, padB = 22, padT = 8;
      const max = Math.max(...S.map((x) => x.kwh), 0);
      const wh = max < 0.1, f = wh ? 1000 : 1, unit = wh ? "Wh" : "kWh";
      const top = niceMax((max || 0.01) * f) / f;
      const svg = sv("svg", { viewBox: `0 0 ${W} ${Hh}`, role: "img", "aria-label": title.textContent });
      for (let i = 0; i <= 3; i++) {
        const v = (top / 3) * i, y = padT + (Hh - padT - padB) * (1 - v / top);
        svg.append(sv("line", { x1: padL, x2: W, y1: y, y2: y, class: "uc-grid" }));
        const t = sv("text", { x: padL - 6, y: y + 4, "text-anchor": "end", class: "uc-axis" }); t.textContent = num(v * f, top * f < 1 ? 2 : top * f < 10 ? 1 : 0); svg.append(t);
      }
      const cw = (W - padL) / S.length, bw = Math.max(3, cw - 2);
      S.forEach((x, i) => {
        const g = sv("g", { class: "uc-col" + (st.sel === i ? " sel" : ""), tabindex: "0", role: "button", "aria-label": `${x.long}: ${kwhTxt(x.kwh)}` });
        const x0 = padL + i * cw;
        g.append(sv("rect", { x: x0, y: padT, width: cw, height: Hh - padT - padB, class: "uc-hit" }));
        const hgt = (Hh - padT - padB) * (x.kwh / top);
        if (hgt > 0.5) {
          const y = Hh - padB - hgt, r = Math.min(4, bw / 2, hgt);
          g.append(sv("path", { class: "uc-bar", d: `M${x0 + 1},${Hh - padB} V${y + r} Q${x0 + 1},${y} ${x0 + 1 + r},${y} H${x0 + 1 + bw - r} Q${x0 + 1 + bw},${y} ${x0 + 1 + bw},${y + r} V${Hh - padB} Z` }));
        }
        const every = S.length > 24 ? 5 : 3;
        if (i % every === 0 || i === S.length - 1) {
          const t = sv("text", { x: x0 + cw / 2, y: Hh - 6, "text-anchor": "middle", class: "uc-axis" }); t.textContent = x.label; g.append(t);
        }
        const show = () => {
          tip.replaceChildren(el("b", "", kwhTxt(x.kwh) + " · ~" + krTxt(x.kr)), el("span", "", x.long));
          const box = chart.getBoundingClientRect(), r = svg.getBoundingClientRect();
          tip.style.left = ((x0 + cw / 2) / W) * r.width + "px";
          tip.style.top = ((Hh - padB - hgt) / Hh) * r.height + (r.top - box.top) + "px";
          tip.hidden = false;
        };
        g.addEventListener("pointerenter", show);
        g.addEventListener("focus", show);
        g.addEventListener("pointerleave", () => { tip.hidden = true; });
        g.addEventListener("blur", () => { tip.hidden = true; });
        g.addEventListener("click", () => { st.sel = st.sel === i ? null : i; draw(); });
        g.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); st.sel = st.sel === i ? null : i; draw(); } });
        svg.append(g);
      });
      svg.append(sv("line", { x1: padL, x2: W, y1: Hh - padB, y2: Hh - padB, stroke: "rgba(128,128,128,.5)", "stroke-width": 1 }));
      title.textContent = title.textContent.replace(/^kWh/, unit);
      chart.replaceChildren(svg, tip); tip.hidden = true;

      // Detalle de la barra tocada
      if (st.sel != null && S[st.sel]) {
        const x = S[st.sel];
        const top3 = Object.entries(x.by).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([id, v]) => `${devName(id)} ${kwhTxt(v)}`);
        detail.replaceChildren(el("b", "", `${x.long}: ${kwhTxt(x.kwh)} (~${krTxt(x.kr)})`), document.createTextNode(top3.length ? " · " + top3.join(" · ") : " · sin consumo"));
      } else detail.textContent = "Toca una barra para ver el detalle, o un equipo para ver solo ese.";

      // Por equipo (sirve también como tabla de datos)
      const per = {};
      const src = st.sel != null ? [S[st.sel]] : S;
      for (const x of src) for (const [id, v] of Object.entries(x.by)) per[id] = (per[id] || 0) + v;
      const kinds = st.data.devices.filter((d) => st.kind === "all" || d.kind === st.kind);
      const rows = kinds.map((d) => ({ d, v: per[d.id] || 0 })).sort((a, b) => b.v - a.v);
      const mx = Math.max(...rows.map((r) => r.v), 0) || 1;
      const allKwh = rows.reduce((t, r) => t + r.v, 0) || 1;
      const krPerKwh = sum ? sumKr / sum : (st.data.price || 0);
      sub.textContent = st.sel != null ? `Por equipo · ${S[st.sel].long}` : "Por equipo";
      list.replaceChildren(...rows.map(({ d, v }) => {
        const li = el("li", "uc-row" + (st.device === d.id ? " sel" : "")); li.tabIndex = 0; li.setAttribute("role", "button");
        li.setAttribute("aria-pressed", String(st.device === d.id));
        const n = el("span", "n", d.name); n.append(el("small", "", (d.kind === "plug" ? "Enchufe" : "Luz") + (d.room ? " · " + d.room : "")));
        const tr = el("span", "uc-track"); const bar = el("i"); bar.style.width = (v / mx) * 100 + "%"; tr.append(bar);
        const val = el("span", "v", kwhTxt(v)); val.append(el("small", "", `~${krTxt(v * krPerKwh)} · ${Math.round((v / allKwh) * 100)} %`));
        li.append(n, tr, val);
        const pick = () => { st.device = st.device === d.id ? null : d.id; st.sel = null; draw(); };
        li.addEventListener("click", pick);
        li.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(); } });
        return li;
      }));
      const since = st.data.days[0] && st.data.days[0].date;
      note.textContent = `Medido por cada Shelly y valorizado con el precio real de cada hora. Se guarda desde ${since ? dayLbl(since) : "hoy"}; cada barra por hora junta lo de la última media hora.`;
    }

    function niceMax(v) {
      const p = Math.pow(10, Math.floor(Math.log10(v))), n = v / p;
      return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
    }

    function refresh() {
      root.style.opacity = st.data ? ".6" : "";
      return load().then((d) => { st.data = d; root.style.opacity = ""; container.replaceChildren(root); draw(); })
        .catch(() => { root.style.opacity = ""; if (!st.data) container.replaceChildren(el("div", "uc-empty", "No se pudo cargar el consumo.")); });
    }
    refresh();
    return { refresh };
  }

  window.NexusUsageChart = { mount };
})();
