// Consumo de las ampolletas Shelly. La tablet manda cada ~30 min el contador
// acumulado de cada ampolleta (aenergy.total, en Wh). Aquí se suman las diferencias
// por día y por mes, y se valoriza cada tramo con el precio real de ese momento
// (spot + contrato + red + impuesto, con IVA), así el costo sigue al precio por hora.
import { getPower } from "./extras.js";
import { markPowerMonthStale } from "./cache.js";

const KEY = "lights:energy";
const fDay = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: "Europe/Stockholm" });
const fHour = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hour12: false, timeZone: "Europe/Stockholm" });
const KEEP_DAYS = 62;
let summaryCache = { at: 0, data: undefined };
let summaryInflight = null;
let lastPowerMonthMark = 0;

const r3 = (x) => Math.round(x * 1000) / 1000;
const r2 = (x) => Math.round(x * 100) / 100;

function totals(e) {
  let mWh = 0, mKr = 0, dWh = 0, dKr = 0;
  for (const b of Object.values(e.bulbs || {})) { mWh += b.m || 0; mKr += b.mk || 0; dWh += b.d || 0; dKr += b.dk || 0; }
  return { month: { kwh: r3(mWh / 1000), kr: r2(mKr) }, today: { kwh: r3(dWh / 1000), kr: r2(dKr) } };
}

export async function trackEnergy(env, energy) {
  if (!energy || typeof energy !== "object") return;
  const day = fDay.format(new Date());
  const month = day.slice(0, 7);
  const e = (await env.NEXUS_KV.get(KEY, "json")) || { month, day, since: day, bulbs: {} };
  if (e.month !== month) {
    e.prev = { month: e.month, ...totals(e).month };
    for (const b of Object.values(e.bulbs)) { b.m = 0; b.mk = 0; }
    e.month = month;
  }
  // Historial: kWh por día y por hora de cada aparato (para los gráficos)
  if (!e.days) {
    e.days = {};
    if (e.day === day) { e.days[day] = {}; for (const [id, b] of Object.entries(e.bulbs)) if (b.d) e.days[day][id] = [b.d, b.dk || 0]; }
  }
  if (e.day !== day) {
    for (const b of Object.values(e.bulbs)) { b.d = 0; b.dk = 0; }
    e.day = day;
  }
  if (!e.hours || e.hours.day !== day) { if (e.hours) e.hoursPrev = e.hours; e.hours = { day, h: {} }; }
  const hour = Number(fHour.format(new Date())) % 24;
  const today = e.days[day] || (e.days[day] = {});
  let measuredDelta = 0;
  let price = e.price || 0;
  try { price = (await getPower()).real.now || price; } catch { /* se usa el último precio conocido */ }
  for (const [id, raw] of Object.entries(energy).slice(0, 40)) {
    const wh = Number(raw);
    if (!id || !Number.isFinite(wh) || wh < 0) continue;
    const b = e.bulbs[id.slice(0, 40)] || (e.bulbs[id.slice(0, 40)] = { m: 0, mk: 0, d: 0, dk: 0 });
    if (b.last != null) {
      // Si el contador volvió a cero (se cortó la luz o se reinició) cuenta desde cero
      let delta = wh >= b.last ? wh - b.last : wh;
      if (delta > 5000) delta = 0; // una ampolleta de 9 W no gasta 5 kWh en media hora: dato raro
      measuredDelta += delta;
      const kr = (delta / 1000) * price;
      b.m += delta; b.d += delta; b.mk += kr; b.dk += kr;
      if (delta > 0) {
        const k = id.slice(0, 40);
        const t = today[k] || (today[k] = [0, 0]); t[0] += delta; t[1] += kr;
        const hs = e.hours.h[k] || (e.hours.h[k] = new Array(24).fill(0)); hs[hour] += delta;
      }
    }
    b.last = wh;
  }
  // Se guardan solo los últimos ~2 meses de días
  const ds = Object.keys(e.days).sort();
  for (const d of ds.slice(0, Math.max(0, ds.length - KEEP_DAYS))) delete e.days[d];
  e.price = price;
  e.at = Date.now();
  await env.NEXUS_KV.put(KEY, JSON.stringify(e));
  // Energía medida nueva: powerMonth queda `dirty` (la consulta directa
  // recalcula; el snapshot frecuente no). Como mucho una marca por hora
  // por isolate: el reporte llega cada ~30 min y no hace falta más.
  summaryCache = { at: 0, data: undefined };
  if (measuredDelta > 0 && Date.now() - lastPowerMonthMark > 3600 * 1000) {
    lastPowerMonthMark = Date.now();
    await markPowerMonthStale(env, month);
  }
}

// Resumen para la tablet, el celular y la voz. Se cachea 60 s en el isolate
// (el estado on/off/conexión va por otro camino y sigue siendo inmediato):
// con Casa abierta el celular pide /api/lights cada pocos segundos y esto
// eran 2 lecturas KV por pedido para un dato que cambia cada ~30 min.
// trackEnergy lo invalida al llegar un reporte nuevo.
export async function energySummary(env) {
  if (summaryCache.data !== undefined && Date.now() - summaryCache.at < 60 * 1000) return summaryCache.data;
  if (!summaryInflight) {
    summaryInflight = loadEnergySummary(env)
      .then((data) => { summaryCache = { at: Date.now(), data }; return data; })
      .finally(() => { summaryInflight = null; });
  }
  return summaryInflight;
}

async function loadEnergySummary(env) {
  const e = await env.NEXUS_KV.get(KEY, "json");
  if (!e) return null;
  const day = fDay.format(new Date());
  const t = totals(e);
  if (e.day !== day) t.today = { kwh: 0, kr: 0 };
  if (e.month !== day.slice(0, 7)) { e.prev = { month: e.month, ...t.month }; t.month = { kwh: 0, kr: 0 }; }
  const bulbs = {};
  const thisMonth = e.month === day.slice(0, 7), thisDay = e.day === day;
  for (const [id, b] of Object.entries(e.bulbs || {})) bulbs[id] = {
    kwh: r3((thisMonth ? b.m || 0 : 0) / 1000), kr: r2(thisMonth ? b.mk || 0 : 0),
    dkwh: r3((thisDay ? b.d || 0 : 0) / 1000), dkr: r2(thisDay ? b.dk || 0 : 0),
  };
  // Por separado: luces y enchufes
  const st = await env.NEXUS_KV.get("lights", "json").catch(() => null);
  const plugIds = new Set(((st && st.bulbs) || []).filter((b) => b.kind === "plug").map((b) => b.id));
  const part = (plug) => {
    let kwh = 0, kr = 0, dkwh = 0, dkr = 0;
    for (const [id, b] of Object.entries(bulbs)) if (plugIds.has(id) === plug) { kwh += b.kwh; kr += b.kr; dkwh += b.dkwh; dkr += b.dkr; }
    return { kwh: r3(kwh), kr: r2(kr), today: { kwh: r3(dkwh), kr: r2(dkr) } };
  };
  return { ...t, prev: e.prev || null, price: e.price || null, at: e.at, since: e.since || null, bulbs, lights: part(false), plugs: plugIds.size ? part(true) : null };
}

// Historial para los gráficos: días (hasta 62), horas de hoy y de ayer, y qué es cada aparato
export async function energyHistory(env) {
  const [e, st] = await Promise.all([env.NEXUS_KV.get(KEY, "json"), env.NEXUS_KV.get("lights", "json").catch(() => null)]);
  const devices = ((st && st.bulbs) || []).map((b) => ({ id: b.id, name: b.name || "Sin nombre", kind: b.kind === "plug" ? "plug" : "light", room: b.room || "" }));
  if (!e) return { devices, days: [], hours: null, hoursPrev: null, price: null };
  const r4 = (x) => Math.round(x * 10000) / 10000;
  const days = Object.entries(e.days || {}).sort(([a], [b]) => a.localeCompare(b)).map(([date, by]) => {
    let wh = 0, kr = 0; const out = {};
    for (const [id, [w, k]] of Object.entries(by)) { wh += w; kr += k; out[id] = r4(w / 1000); }
    return { date, kwh: r4(wh / 1000), kr: r2(kr), by: out };
  });
  const hrs = (H) => {
    if (!H) return null;
    const total = new Array(24).fill(0), by = {};
    for (const [id, arr] of Object.entries(H.h || {})) { by[id] = arr.map((w) => r4(w / 1000)); arr.forEach((w, i) => { total[i] += w; }); }
    return { date: H.day, kwh: total.map((w) => r4(w / 1000)), by };
  };
  return { devices, days, hours: hrs(e.hours), hoursPrev: hrs(e.hoursPrev), price: e.price || null, since: e.since || null };
}
