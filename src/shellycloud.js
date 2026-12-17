// Control de las luces y enchufes Shelly por la nube de Shelly (Cloud Control API v2).
// Así el celular los prende y apaga aunque la tablet esté apagada o sin conexión.
// La clave (SHELLY_AUTH_KEY) y el servidor (SHELLY_SERVER) son secretos del Worker:
// nunca están en el código público ni en la tablet.
// Límite de la nube: 1 consulta por segundo, así que varias se mandan juntas (grupos).

import { createSerialLimiter, createCoalescer } from "./cache.js";

export const cloudReady = (env) => !!(env.SHELLY_AUTH_KEY && env.SHELLY_SERVER);

// Limitador ÚNICO de la nube de Shelly (1 petición/segundo), compartido con
// devices.js: antes cada módulo llevaba su propio reloj y dos llamadas a la
// vez (estado + orden, o Casa + celular) podían salir juntas y chocar con
// el límite. Ahora todo pasa por esta cola serie.
export const shellyLimiter = createSerialLimiter(1050);

function base(env) {
  const s = String(env.SHELLY_SERVER || "").trim().replace(/\/+$/, "");
  return /^https?:\/\//.test(s) ? s : "https://" + s;
}

// "shellyplugmg3-70af09fa0850" → id de la nube "70af09fa0850"; canal: "…-1" → 1
export function cloudId(id) {
  const m = String(id || "").match(/([0-9a-f]{12})(?:-(\d+))?$/i);
  return m ? { id: m[1].toLowerCase(), channel: m[2] ? Number(m[2]) : 0 } : null;
}

async function call(env, path, body) {
  return shellyLimiter.schedule(async () => {
  const r = await fetch(`${base(env)}${path}?auth_key=${encodeURIComponent(env.SHELLY_AUTH_KEY)}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const text = await r.text();
  let j = null; try { j = text ? JSON.parse(text) : null; } catch { /* respuesta sin JSON */ }
  if (!r.ok) {
    const code = (j && j.error) || "HTTP " + r.status;
    const ES = { DEVICE_OFFLINE: "el aparato está sin conexión", DEVICE_NOT_FOUND: "la nube no conoce ese aparato", DEVICE_FAILED_COMMAND: "el aparato no aceptó la orden", BAD_REQUEST: "orden no válida" };
    const e = new Error(ES[code] || "la nube de Shelly respondió " + code); e.code = code; throw e;
  }
  return j;
  });
}

// list: [{ id, kind }] (los de la tablet); args: { on?, brightness?, ct? }
// Devuelve { ok: [ids], failed: { id: mensaje } }
export async function cloudSet(env, list, args) {
  const out = { ok: [], failed: {} };
  const items = list.map((b) => ({ b, c: cloudId(b.id) })).filter((x) => x.c);
  const lightCmd = {};
  if (typeof args.on === "boolean") lightCmd.on = args.on;
  if (args.brightness) lightCmd.brightness = args.brightness;
  if (args.ct) lightCmd.temperature = Math.max(2700, Math.min(6500, args.ct));
  const plugs = items.filter((x) => x.b.kind === "plug");
  const lights = items.filter((x) => x.b.kind !== "plug");
  if (plugs.length && typeof args.on !== "boolean") plugs.length = 0; // a un enchufe solo se le prende o apaga
  const single = plugs.length + lights.length === 1;
  if (single) {
    const x = plugs[0] || lights[0];
    try {
      if (x.b.kind === "plug") await call(env, "/v2/devices/api/set/switch", { id: x.c.id, channel: x.c.channel, on: args.on });
      else await call(env, "/v2/devices/api/set/light", { id: x.c.id, channel: x.c.channel, ...lightCmd });
      out.ok.push(x.b.id);
    } catch (e) { out.failed[x.b.id] = e.message; }
    if (out.ok.length) invalidateCloudStatus([x.c.id]);
    return out;
  }
  // Varios: una sola consulta de grupo
  const body = {};
  if (plugs.length) body.switch = { ids: plugs.map((x) => `${x.c.id}_${x.c.channel}`), command: { on: args.on } };
  if (lights.length) body.light = { ids: lights.map((x) => `${x.c.id}_${x.c.channel}`), command: lightCmd };
  if (!body.switch && !body.light) return out;
  try {
    const j = await call(env, "/v2/devices/api/set/groups", body);
    const bad = (j && j.failedCommands) || {};
    for (const x of [...plugs, ...lights]) {
      const k = `${x.c.id}_${x.c.channel}`;
      if (bad[k]) out.failed[x.b.id] = String(bad[k]); else out.ok.push(x.b.id);
    }
  } catch (e) { for (const x of [...plugs, ...lights]) out.failed[x.b.id] = e.message; }
  if (out.ok.length) invalidateCloudStatus([...plugs, ...lights].filter((x) => out.ok.includes(x.b.id)).map((x) => x.c.id));
  return out;
}

// Estado crudo de la nube por id de aparato, cacheado 20 s por aparato y
// con coalescing: Casa abierta + celular + asistente pidiendo a la vez hacen
// una sola consulta (de a 10 aparatos). Lo comparten cloudState (luces del
// plano) y getDevices (dispositivos configurados), que antes consultaban
// por separado con throttles separados. Una orden que obedece invalida su
// aparato: el siguiente estado lo vuelve a preguntar y confirma de verdad.
const STATUS_TTL_MS = 20 * 1000;
const statusCache = new Map(); // id nube (minúsculas) -> { at, device|null }
const statusCoalescer = createCoalescer();

export function invalidateCloudStatus(ids) {
  for (const id of ids || []) statusCache.delete(String(id).toLowerCase());
}

export async function cloudStatus(env, ids) {
  const want = [...new Set((ids || []).map((x) => String(x).toLowerCase()).filter(Boolean))];
  const fresh = (id) => { const h = statusCache.get(id); return h && Date.now() - h.at < STATUS_TTL_MS; };
  const missing = want.filter((id) => !fresh(id));
  if (missing.length) {
    await statusCoalescer.run(missing.slice().sort().join(","), async () => {
      const still = missing.filter((id) => !fresh(id));
      for (let i = 0; i < still.length; i += 10) {
        const chunk = still.slice(i, i + 10);
        const arr = await call(env, "/v2/devices/api/get", { ids: chunk, select: ["status"] });
        const seen = new Set();
        for (const d of Array.isArray(arr) ? arr : []) {
          const id = String(d.id).toLowerCase();
          seen.add(id);
          statusCache.set(id, { at: Date.now(), device: d });
        }
        // La nube no lo conoce: se recuerda 20 s para no repreguntar en cada poll
        for (const id of chunk) if (!seen.has(id)) statusCache.set(id, { at: Date.now(), device: null });
      }
    });
  }
  const out = {};
  for (const id of want) { const h = statusCache.get(id); if (h) out[id] = h.device; }
  return out;
}

// Estado real desde la nube. Devuelve { idTablet: { on, brightness, ct, power, online } }
export async function cloudState(env, list) {
  const res = {};
  const items = list.map((b) => ({ b, c: cloudId(b.id) })).filter((x) => x.c);
  const byId = await cloudStatus(env, items.map((x) => x.c.id));
  for (const x of items) {
    const d = byId[x.c.id];
    if (!d) continue;
    const st = d.status || {};
    const comp = st[`switch:${x.c.channel}`] || st[`cct:${x.c.channel}`] || st[`light:${x.c.channel}`];
    res[x.b.id] = { online: !!d.online };
    if (comp) Object.assign(res[x.b.id], {
      on: !!comp.output, brightness: comp.brightness, ct: comp.ct || comp.temperature,
      power: comp.apower || 0,
    });
  }
  return res;
}

// Solo para tests.
export const _test = {
  reset() { statusCache.clear(); statusCoalescer.clear(); shellyLimiter.setIntervalMs(1050); },
  setLimiterMs(ms) { shellyLimiter.setIntervalMs(ms); },
  expireStatus() { for (const v of statusCache.values()) v.at -= STATUS_TTL_MS + 1; },
};
