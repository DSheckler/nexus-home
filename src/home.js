// Snapshot de la casa para /api/home, partido en core/slow (bloque B 1.42.0).
//
// - core: lo frecuente y barato (solo KV): temporizadores, compras, notas,
//   basura, ajustes, fechas, recordatorios, tareas, plantas, menú, colegio,
//   familia lejos, presencia, recados y cuota IA. Sin externos ni cálculos.
// - slow: lo que cuesta o cambia despacio: precio de la luz, avisos SMHI,
//   aire, aurora, temporada, sugerencias de compra, boletas y powerMonth.
//   Se cachea 5 min en el isolate (30 s si algo falló, para reintentar
//   pronto) y un campo que falla conserva su último valor bueno.
// - Sin ?part (o part desconocido): respuesta completa de siempre, con los
//   mismos campos que antes para que el panel actual no note nada; el slow
//   sale de la caché y powerMonth de su caché KV (nunca el cálculo pesado
//   en el camino frecuente, salvo la primera vez o pasadas 2 h).
//
// ?part=core y ?part=slow omiten los campos de la otra parte (no van en
// null): el cliente fusiona con lo que ya tenía, {...previo, ...core}.

import * as H from "./household.js";
import * as P from "./planner.js";
import * as L from "./life.js";
import * as S from "./smart.js";
import { getPower, getWarnings } from "./extras.js";
import { getAir, getAurora } from "./outdoor.js";
import { powerMonthCached } from "./consumption.js";
import { getUsage, DAILY_FREE } from "./usage.js";
import { createCoalescer } from "./cache.js";

export const CORE_FIELDS = ["timers", "shopping", "notes", "garbage", "settings", "dates", "reminders", "chores", "plants", "menu", "school", "abroad", "presence", "errands", "ai"];
export const SLOW_FIELDS = ["power", "warnings", "air", "aurora", "season", "shopSuggest", "receipts", "powerMonth"];

const safe = (p) => p.catch(() => null);

async function coreSnapshot(env) {
  const [timers, shopping, notes, garbage, settings, dates, reminders, chores, plants, menu, school, abroad, presence, errands, used] = await Promise.all([
    safe(H.listTimers(env)), safe(H.listShopping(env)), safe(H.listNotes(env)),
    safe(H.nextPickups(env)), safe(H.getSettings(env)), safe(H.upcomingDates(env, 7)),
    safe(P.listReminders(env)), safe(P.listChores(env)), safe(L.listPlants(env)),
    safe(L.getMenu(env, 2)), safe(L.schoolSummary(env)), safe(L.getAbroad(env)),
    safe(S.getPresence(env)), safe(S.listErrands(env)), getUsage(env).catch(() => 0),
  ]);
  return { timers, shopping, notes, garbage, settings, dates, reminders, chores, plants, menu, school, abroad, presence, errands, ai: { used, free: DAILY_FREE } };
}

const SLOW_TTL_MS = 5 * 60 * 1000;
const SLOW_RETRY_MS = 30 * 1000;
let slowCache = { at: 0, ttlMs: 0, data: null };
const slowCoalescer = createCoalescer();

async function loadSlow(env) {
  const shopping = await safe(H.listShopping(env));
  const [power, warnings, air, aurora, shopSuggest, receipts, powerMonth] = await Promise.all([
    safe(getPower()), safe(getWarnings(env)), safe(getAir(env)), safe(getAurora(env)),
    safe(S.shoppingSuggestions(env, shopping || [])), safe(S.receiptsSummary(env)),
    safe(powerMonthCached(env)),
  ]);
  const data = {
    power, warnings, air, aurora, season: L.seasonNotices(7), shopSuggest,
    receipts: receipts && { current: receipts.current, previous: receipts.previous },
    powerMonth,
  };
  // Un campo que falló conserva su último valor bueno en vez de parpadear a null
  const prev = slowCache.data;
  if (prev) for (const k of SLOW_FIELDS) if (data[k] == null && prev[k] != null) data[k] = prev[k];
  const incomplete = SLOW_FIELDS.some((k) => data[k] == null);
  slowCache = { at: Date.now(), ttlMs: incomplete ? SLOW_RETRY_MS : SLOW_TTL_MS, data };
  return data;
}

async function slowSnapshot(env) {
  if (slowCache.data && Date.now() - slowCache.at < slowCache.ttlMs) {
    return { data: slowCache.data, at: slowCache.at, stale: false };
  }
  try {
    const data = await slowCoalescer.run("slow", () => loadSlow(env));
    return { data, at: slowCache.at, stale: false };
  } catch (e) {
    if (slowCache.data) return { data: slowCache.data, at: slowCache.at, stale: true };
    throw e;
  }
}

// part: "core" | "slow" | cualquier otra cosa = completo (compatible)
export async function homeSnapshot(env, part) {
  if (part === "core") return { part: "core", ...(await coreSnapshot(env)), now: Date.now() };
  if (part === "slow") {
    const slow = await slowSnapshot(env);
    return { part: "slow", ...slow.data, slowAt: slow.at, ...(slow.stale ? { slowStale: true } : {}), now: Date.now() };
  }
  const [core, slow] = await Promise.all([coreSnapshot(env), slowSnapshot(env)]);
  return { part: "full", ...core, ...slow.data, slowAt: slow.at, ...(slow.stale ? { slowStale: true } : {}), now: Date.now() };
}

// Solo para tests.
export const _test = {
  reset() { slowCache = { at: 0, ttlMs: 0, data: null }; slowCoalescer.clear(); },
  expireSlow() { slowCache.at -= SLOW_TTL_MS + 1; },
};
