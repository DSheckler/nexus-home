// Consumo de las ampolletas Shelly. La tablet manda cada ~30 min el contador
// acumulado de cada ampolleta (aenergy.total, en Wh). Aquí se suman las diferencias
// por día y por mes, y se valoriza cada tramo con el precio real de ese momento
// (spot + contrato + red + impuesto, con IVA), así el costo sigue al precio por hora.
import { getPower } from "./extras.js";

const KEY = "lights:energy";
const fDay = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: "Europe/Stockholm" });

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
  if (e.day !== day) {
    for (const b of Object.values(e.bulbs)) { b.d = 0; b.dk = 0; }
    e.day = day;
  }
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
      const kr = (delta / 1000) * price;
      b.m += delta; b.d += delta; b.mk += kr; b.dk += kr;
    }
    b.last = wh;
  }
  e.price = price;
  e.at = Date.now();
  await env.NEXUS_KV.put(KEY, JSON.stringify(e));
}

// Resumen para la tablet, el celular y la voz
export async function energySummary(env) {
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
