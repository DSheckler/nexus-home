// Lo que se paga de luz en el mes, sin contador conectado.
//
// No hay forma automática de leer el consumo (ni la red ni la compañía tienen API), así que:
// - Durante el mes se ESTIMA: consumo diario habitual × precio real de cada hora
//   (spot + compañía + red + impuesto, con IVA), repartido según un perfil típico de un departamento.
// - Cuando llega la factura se anota el total de kWh del mes ("lectura"). Con eso el mes
//   queda calculado con datos reales y el consumo diario de los meses siguientes se ajusta.
//
// Los precios spot de los días pasados se guardan en KV (no cambian), así que cada día solo
// se descarga una vez.

import { config } from "./config.js";
import { pricesFor, hourly, contractFor, VAT } from "./extras.js";
import { energySummary } from "./lightenergy.js";
import { createCoalescer, powerMonthCacheKey, invalidatePowerMonth } from "./cache.js";

const TZ = "Europe/Stockholm";
const fKey = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: TZ });
const fHour = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hour12: false, timeZone: TZ });
const READINGS = "power:readings";

// Reparto del consumo de un día en un departamento sin calefacción eléctrica: poco de noche,
// picos al desayunar y, sobre todo, de 17 a 21 (cocina, luces, tele, lavadora).
const RAW = [0.6, 0.5, 0.5, 0.5, 0.5, 0.6, 0.9, 1.2, 1.1, 0.9, 0.9, 0.9, 1.0, 0.9, 0.9, 1.0, 1.2, 1.5, 1.7, 1.6, 1.4, 1.2, 1.0, 0.8];
const SUM = RAW.reduce((a, b) => a + b, 0);
const PROFILE = RAW.map((x) => x / SUM);

const daysIn = (month) => { const [y, m] = month.split("-").map(Number); return new Date(Date.UTC(y, m, 0)).getUTCDate(); };
const monthOf = (key) => key.slice(0, 7);
const prevMonth = (month) => { const [y, m] = month.split("-").map(Number); return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`; };
const round = (x, d = 0) => +x.toFixed(d);

// Precio spot por hora (kr/kWh sin IVA) de un día: 24 valores
async function dayPrices(env, key, today) {
  const kvKey = `spot:${config().zone}:${key}`;
  if (key < today) {
    const cached = await env.NEXUS_KV.get(kvKey, "json");
    if (cached) return cached;
  }
  const raw = await pricesFor(key).catch(() => null);
  if (!raw || !raw.length) return null;
  const h = hourly(raw);
  const out = Array.from({ length: 24 }, (_, i) => {
    const x = h.find((e) => Number(e.h) === i);
    return x ? x.sek : h.reduce((s, e) => s + e.sek, 0) / h.length; // día del cambio de hora
  });
  if (key < today) await env.NEXUS_KV.put(kvKey, JSON.stringify(out), { expirationTtl: 420 * 86400 });
  return out;
}

// ---------- lecturas de factura ----------
export async function listReadings(env) {
  return (await env.NEXUS_KV.get(READINGS, "json")) || [];
}

export async function saveReading(env, { month, kwh }) {
  month = String(month || "");
  const n = Number(String(kwh).replace(",", "."));
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error("Mes no válido (formato AAAA-MM)");
  if (month >= monthOf(fKey.format(new Date()))) throw new Error("Solo se pueden anotar meses ya terminados");
  if (!(n > 0 && n < 20000)) throw new Error("Consumo no válido (kWh del mes)");
  const list = (await listReadings(env)).filter((r) => r.month !== month);
  list.push({ month, kwh: round(n, 1), at: Date.now() });
  list.sort((a, b) => (a.month < b.month ? -1 : 1));
  await env.NEXUS_KV.put(READINGS, JSON.stringify(list.slice(-36)));
  await invalidatePowerMonth(env, monthOf(fKey.format(new Date())));
  return list.slice(-36);
}

export async function deleteReading(env, month) {
  const list = (await listReadings(env)).filter((r) => r.month !== month);
  await env.NEXUS_KV.put(READINGS, JSON.stringify(list));
  await invalidatePowerMonth(env, monthOf(fKey.format(new Date())));
  return list;
}

// Consumo diario que se usa para estimar: el mismo mes del año pasado si se anotó;
// si no, el último mes anotado (de los últimos 3); si no, el consumo anual de la configuración.
// ---------- Equipos de la casa ----------
// Lo que está siempre enchufado o se usa a diario (refrigerador, router, computador, tele…).
// Cada uno: { name, w, h } (watts × horas al día) o { name, kwhYear } (la etiqueta de energía).
// Sumado a lo que miden los Shelly da el consumo diario de la casa sin esperar la factura.
const APPL = "power:appliances";
export const APPLIANCE_EXAMPLES = [
  { name: "Router Wi-Fi", w: 10, h: 24 },
  { name: "Refrigerador", kwhYear: 170 },
  { name: "Congelador", kwhYear: 220 },
  { name: "Computador", w: 120, h: 6 },
  { name: "PlayStation 5", w: 200, h: 2 },
  { name: "Televisor", w: 90, h: 4 },
  { name: "Cocina, horno, hervidor y lavadora", kwhYear: 900 },
];
const kwhDay = (a) => (Number(a.kwhYear) > 0 ? Number(a.kwhYear) / 365 : (Number(a.w) || 0) * Math.min(24, Number(a.h) || 0) / 1000);

export async function getAppliances(env) {
  return (await env.NEXUS_KV.get(APPL, "json")) || { items: [], at: 0 };
}
export async function saveAppliances(env, items) {
  if (!Array.isArray(items)) throw new Error("Lista no válida");
  const clean = items.slice(0, 30).map((a) => {
    const name = String(a.name || "").trim().slice(0, 50);
    const o = { name };
    if (Number(a.kwhYear) > 0) o.kwhYear = Math.min(20000, Math.round(Number(a.kwhYear) * 10) / 10);
    else { o.w = Math.max(0, Math.min(10000, Math.round(Number(a.w) || 0))); o.h = Math.max(0, Math.min(24, Math.round((Number(a.h) || 0) * 10) / 10)); }
    if (Number(a.count) > 1) o.count = Math.min(10, Math.round(Number(a.count)));
    return o;
  }).filter((a) => a.name && kwhDay(a) > 0);
  const v = { items: clean, at: Date.now() };
  await env.NEXUS_KV.put(APPL, JSON.stringify(v));
  await invalidatePowerMonth(env, monthOf(fKey.format(new Date())));
  return v;
}

// Lo que miden los propios Shelly este mes, por separado luces y enchufes:
// kWh de hoy y del mes (leídos de los contadores de cada aparato) y el promedio diario
async function shellyMeasured(env, month) {
  const e = await energySummary(env).catch(() => null);
  if (!e || !e.month || !e.month.kwh) return null;
  const start = Math.max(Date.parse(month + "-01T00:00:00+01:00"), e.since ? Date.parse(e.since + "T00:00:00+01:00") : 0);
  const days = Math.max(0.5, (Date.now() - start) / 86400000);
  const part = (name, p) => p ? { name, kwhDay: p.kwh / days, measured: { today: p.today ? p.today.kwh : 0, todayKr: p.today ? p.today.kr : 0, month: p.kwh, monthKr: p.kr } } : null;
  const rows = e.lights || e.plugs
    ? [part("Luces Shelly (medido)", e.lights), part("Enchufes Shelly (medido)", e.plugs)].filter(Boolean)
    : [part("Luces y enchufes Shelly (medido)", { ...e.month, today: e.today })].filter(Boolean);
  return { perDay: e.month.kwh / days, rows };
}

function dailyRate(readings, month, inv, shelly) {
  if (inv && inv.items && inv.items.length) {
    const sum = inv.items.reduce((t, a) => t + kwhDay(a) * (a.count || 1), 0) + (shelly || 0);
    return { perDay: sum, basis: `los equipos de la casa (${String(round(sum, 1)).replace(".", ",")} kWh al día${shelly ? ", con lo que miden los Shelly" : ""})` };
  }
  const [y, m] = month.split("-");
  const lastYear = readings.find((r) => r.month === `${Number(y) - 1}-${m}`);
  if (lastYear) return { perDay: lastYear.kwh / daysIn(lastYear.month), basis: `el consumo de ${label(lastYear.month)}` };
  let p = month;
  for (let i = 0; i < 3; i++) {
    p = prevMonth(p);
    const r = readings.find((x) => x.month === p);
    if (r) return { perDay: r.kwh / daysIn(r.month), basis: `el consumo de ${label(r.month)}` };
  }
  const year = Number(config().yearKwh) || 2400;
  return { perDay: year / 365, basis: `un consumo de ${year} kWh al año` };
}

const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
export const label = (month) => `${MONTHS[Number(month.slice(5, 7)) - 1]} de ${month.slice(0, 4)}`;

// Coste de un mes. Si es el mes en curso, hasta ahora. perDay = kWh por día.
async function monthCost(env, month, perDay, forced = null) {
  const today = fKey.format(new Date());
  const nowH = Number(fHour.format(new Date()));
  const total = daysIn(month);
  const days = [];
  for (let d = 1; d <= total; d++) {
    const key = `${month}-${String(d).padStart(2, "0")}`;
    if (key > today) break;
    days.push(key);
  }
  const prices = await Promise.all(days.map((k) => dayPrices(env, k, today)));
  const fixedGrid = Number(config().gridMonthlyKr) || 0;
  const extraOre = (c) => c.ore + config().gridOre + config().taxOre; // öre/kWh con IVA

  // Contratos que pagan la media del mes: necesitan el spot medio (de lo que va de mes)
  const known = prices.filter(Boolean);
  const avgSpot = known.length ? known.flat().reduce((s, x) => s + x, 0) / (known.length * 24) : 0;

  let kwh = 0, energy = 0, fixed = 0, missing = 0;
  days.forEach((key, i) => {
    const c = forced || contractFor(key);
    const share = key === today ? PROFILE.slice(0, nowH + 1).reduce((a, b) => a + b, 0) : 1;
    const dayKwh = perDay * share;
    kwh += dayKwh;
    fixed += (fixedGrid + (Number(c.monthlyKr) || 0)) / total * (key === today ? (nowH + 1) / 24 : 1);
    const p = prices[i];
    if (!p) { missing++; energy += dayKwh * (avgSpot * VAT + extraOre(c) / 100); return; }
    if (c.hourly) {
      const hours = key === today ? nowH + 1 : 24;
      for (let h = 0; h < hours; h++) energy += perDay * PROFILE[h] * (p[h] * VAT + extraOre(c) / 100);
    } else {
      energy += dayKwh * (avgSpot * VAT + extraOre(c) / 100);
    }
  });
  const kr = energy + fixed;
  return {
    month, label: label(month), days: days.length, totalDays: total,
    kwh: round(kwh), energyKr: round(energy), fixedKr: round(fixed), kr: round(kr),
    perKwh: kwh ? round(energy / kwh, 2) : 0, missingDays: missing,
    spot: round(avgSpot, 2),
    hasGridFee: fixedGrid > 0,
  };
}


// Spot medio de un mes completo (kr/kWh sin IVA): para explicar por qué sube o baja la factura
async function monthSpot(env, month) {
  const today = fKey.format(new Date());
  const keys = Array.from({ length: daysIn(month) }, (_, i) => `${month}-${String(i + 1).padStart(2, "0")}`).filter((k) => k < today);
  const days = (await Promise.all(keys.map((k) => dayPrices(env, k, today).catch(() => null)))).filter(Boolean);
  return days.length ? round(days.flat().reduce((a, b) => a + b, 0) / (days.length * 24), 2) : null;
}

// Contrato con el que comparar: el anterior al que se usa ese mes (p. ej. Billinge frente a
// Cheap Energy). Así se ve cada mes si el cambio compensa.
const shortName = (c) => String(c.name || "el contrato anterior").split(/[,(]/)[0].trim();
function compareFor(month) {
  const list = [...(config().contracts || [])].sort((a, b) => (a.from < b.from ? -1 : 1));
  const last = `${month}-${String(daysIn(month)).padStart(2, "0")}`;
  const cur = contractFor(last);
  const i = list.indexOf(cur);
  return i > 0 ? { cur, prev: list[i - 1] } : null;
}
async function withCompare(env, month, perDay, result) {
  const cmp = compareFor(month);
  if (!cmp) return result;
  const alt = await monthCost(env, month, perDay, cmp.prev);
  const factor = result.kr ? (result.forecastKr || result.kr) / result.kr : 1;
  result.compare = {
    name: shortName(cmp.prev), current: shortName(cmp.cur),
    kr: alt.kr, forecastKr: Math.round(alt.kr * factor),
    savedKr: Math.round(alt.kr - result.kr), savedForecastKr: Math.round((alt.kr - result.kr) * factor),
  };
  return result;
}

// Resumen para el panel y la voz: mes en curso (estimado) y meses anotados (calculados).
//
// Es el cálculo pesado del arranque (precios de todo el mes, meses pasados,
// comparación de contrato), así que vive en KV: fresco 2 h, stale hasta 6 h
// si el recálculo falla. Se invalida al anotar/borrar una lectura y al
// cambiar los equipos; la energía medida por los Shelly solo lo marca
// `dirty` (ver cache.js): la consulta directa recalcula, el snapshot
// frecuente sigue sirviendo el dato guardado.
export const POWER_MONTH_FRESH_MS = 2 * 60 * 60 * 1000;
const POWER_MONTH_KV_TTL_SEC = 6 * 3600;
const powerMonthCoalescer = createCoalescer();

async function readPowerMonthCache(env, month) {
  const entry = await env.NEXUS_KV.get(powerMonthCacheKey(month), "json").catch(() => null);
  return entry && entry.data && entry.data.current && typeof entry.at === "number" ? entry : null;
}

export async function powerMonth(env) {
  const month = monthOf(fKey.format(new Date()));
  const entry = await readPowerMonthCache(env, month);
  if (entry && !entry.dirty && Date.now() - entry.at < POWER_MONTH_FRESH_MS) return entry.data;
  try {
    return await powerMonthCoalescer.run(month, async () => {
      const data = await computePowerMonth(env, month);
      await env.NEXUS_KV.put(powerMonthCacheKey(month), JSON.stringify({ at: Date.now(), data }), { expirationTtl: POWER_MONTH_KV_TTL_SEC }).catch(() => {});
      return data;
    });
  } catch (e) {
    if (entry) return entry.data; // stale: mejor la estimación de hace unas horas que un hueco
    throw e;
  }
}

// Para el snapshot frecuente (/api/home): nunca recalcula por `dirty` ni
// dentro de la ventana fresca; solo si no hay nada guardado o el dato ya
// pasó la ventana fresca (como mucho un recálculo cada 2 h por esta vía).
export async function powerMonthCached(env) {
  const month = monthOf(fKey.format(new Date()));
  const entry = await readPowerMonthCache(env, month);
  if (entry && Date.now() - entry.at < POWER_MONTH_FRESH_MS) return entry.data;
  return powerMonth(env).catch(() => (entry ? entry.data : null));
}

async function computePowerMonth(env, month) {
  const readings = await listReadings(env);
  const inv = await getAppliances(env);
  const meas = await shellyMeasured(env, month);
  const shelly = meas ? meas.perDay : 0;
  const rate = dailyRate(readings, month, inv, shelly);
  const current = await monthCost(env, month, rate.perDay);
  // Previsión del mes completo al mismo ritmo
  current.forecastKr = current.days ? round(current.kr / (current.days - 1 + PROFILE.slice(0, Number(fHour.format(new Date())) + 1).reduce((a, b) => a + b, 0)) * current.totalDays) : 0;
  current.forecastKwh = round(rate.perDay * current.totalDays);
  current.basis = rate.basis;
  const pm = prevMonth(month), ps = await monthSpot(env, pm).catch(() => null);
  if (ps) current.prevSpot = { label: label(pm), spot: ps, ratio: current.spot ? round(current.spot / ps, 1) : null };
  current.why = spotWhy(current);
  await withCompare(env, month, rate.perDay, current);
  const past = [];
  for (const r of readings.slice(-6).reverse()) {
    const c = await monthCost(env, r.month, r.kwh / daysIn(r.month)).catch(() => null);
    if (c) await withCompare(env, r.month, r.kwh / daysIn(r.month), c);
    if (c) past.push({ month: r.month, label: c.label, kwh: r.kwh, kr: c.kr, perKwh: c.perKwh, missingDays: c.missingDays, compare: c.compare || null });
  }
  // Reparto del mes por equipo (si hay lista)
  if (inv.items.length) {
    const days = current.totalDays, price = current.kwh ? current.kr / current.kwh : 0;
    const rows = inv.items.map((a) => ({ name: a.name + (a.count > 1 ? ` (${a.count})` : ""), kwhDay: kwhDay(a) * (a.count || 1) }));
    if (meas) rows.push(...meas.rows);
    const total = rows.reduce((t, r) => t + r.kwhDay, 0) || 1;
    current.breakdown = rows.sort((a, b) => b.kwhDay - a.kwhDay).map((r) => ({ ...r, kwhDay: round(r.kwhDay, 2), kwhMonth: round(r.kwhDay * days, 1), kr: round(r.kwhDay * days * price), share: round(r.kwhDay / total * 100) }));
    const last = readings.find((r) => r.month === prevMonth(month));
    if (last) current.billPerDay = round(last.kwh / daysIn(last.month), 1);
  }
  return { current, past, readings: readings.map((r) => r.month) };
}

// Frase para la voz
export async function powerMonthText(env) {
  const { current: c, past } = await powerMonth(env);
  const last = past[0];
  const prev = last ? ` En ${last.label} fueron ${last.kwh} kilovatios hora, unas ${last.kr} coronas.` : " Cuando llegue la factura, anota los kilovatios hora del mes y el cálculo será exacto.";
  const cmp = c.compare ? ` Con ${c.compare.name} habrían sido unas ${c.compare.forecastKr} coronas: ${c.compare.savedForecastKr >= 0 ? `ahorran unas ${c.compare.savedForecastKr}` : `pagan unas ${-c.compare.savedForecastKr} más`}.` : "";
  return `Este mes llevamos unos ${c.kwh} kilovatios hora y unas ${c.kr} coronas de luz, contando la red y los impuestos. A este ritmo, el mes completo saldrá por unas ${c.forecastKr} coronas.${spotWhy(c, true)}${cmp} Es una estimación con ${c.basis}.${prev}`;
}

// Por qué cambia: el spot medio de este mes frente al anterior (solo si la diferencia se nota)
export function spotWhy(c, spoken = false) {
  const p = c.prevSpot;
  if (!p || !c.spot || !p.ratio || (p.ratio > 0.8 && p.ratio < 1.25)) return "";
  const n = (x) => x.toFixed(2).replace(".", ",");
  const prevM = p.label.split(" ")[0];
  const how = p.ratio >= 1.8 ? `${String(p.ratio).replace(".", ",")} veces más caro que en ${prevM}` : p.ratio > 1 ? `más caro que en ${prevM} (${n(p.spot)})` : `más barato que en ${prevM} (${n(p.spot)})`;
  return spoken
    ? ` El precio de la electricidad en el mercado está este mes a ${n(c.spot)} coronas de media, ${how}.`
    : `Spot medio del mes ${n(c.spot)} kr/kWh: ${how}` + (p.ratio >= 1.8 ? ` (${n(p.spot)})` : "") + ".";
}
