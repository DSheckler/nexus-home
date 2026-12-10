// Control de las luces y enchufes Shelly por la nube de Shelly (Cloud Control API v2).
// Así el celular los prende y apaga aunque la tablet esté apagada o sin conexión.
// La clave (SHELLY_AUTH_KEY) y el servidor (SHELLY_SERVER) son secretos del Worker:
// nunca están en el código público ni en la tablet.
// Límite de la nube: 1 consulta por segundo, así que varias se mandan juntas (grupos).

export const cloudReady = (env) => !!(env.SHELLY_AUTH_KEY && env.SHELLY_SERVER);

function base(env) {
  const s = String(env.SHELLY_SERVER || "").trim().replace(/\/+$/, "");
  return /^https?:\/\//.test(s) ? s : "https://" + s;
}

// "shellyplugmg3-70af09fa0850" → id de la nube "70af09fa0850"; canal: "…-1" → 1
export function cloudId(id) {
  const m = String(id || "").match(/([0-9a-f]{12})(?:-(\d+))?$/i);
  return m ? { id: m[1].toLowerCase(), channel: m[2] ? Number(m[2]) : 0 } : null;
}

let lastCall = 0;
async function call(env, path, body) {
  // Respeta el límite de 1 consulta por segundo
  const wait = lastCall + 1050 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastCall = Date.now();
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
  return out;
}

// Estado real desde la nube (de a 10 aparatos por consulta). Devuelve { idTablet: { on, brightness, ct, power, online } }
export async function cloudState(env, list) {
  const res = {};
  const items = list.map((b) => ({ b, c: cloudId(b.id) })).filter((x) => x.c);
  const ids = [...new Set(items.map((x) => x.c.id))];
  for (let i = 0; i < ids.length; i += 10) {
    const arr = await call(env, "/v2/devices/api/get", { ids: ids.slice(i, i + 10), select: ["status"] });
    for (const d of Array.isArray(arr) ? arr : []) {
      const st = d.status || {};
      for (const x of items.filter((y) => y.c.id === String(d.id).toLowerCase())) {
        const comp = st[`switch:${x.c.channel}`] || st[`cct:${x.c.channel}`] || st[`light:${x.c.channel}`];
        res[x.b.id] = { online: !!d.online };
        if (comp) Object.assign(res[x.b.id], {
          on: !!comp.output, brightness: comp.brightness, ct: comp.ct || comp.temperature,
          power: comp.apower || 0,
        });
      }
    }
  }
  return res;
}

