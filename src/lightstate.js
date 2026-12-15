// Estado de luces y enchufes que guarda el servidor: limpieza de lo que manda la tablet y
// actualización con la nube de Shelly. Funciones puras (sin KV) para poder probarlas.

const CONN = ["online", "checking", "offline", "unknown"];
const MAX_AHEAD = 5 * 60 * 1000;          // reloj de la tablet algo adelantado
const MAX_AGE = 400 * 24 * 60 * 60 * 1000; // más viejo que esto no sirve

// lastSeenAt: número entero dentro de un rango razonable; si no, 0 (= no se sabe)
export function cleanSeen(v, now) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0 || n > now + MAX_AHEAD || n < now - MAX_AGE) return 0;
  return Math.round(n);
}

// Una luz o enchufe tal como lo manda la tablet. Con la tablet antigua (sin connectivity) se deduce
// de «off». «off» se conserva para el celular actual: true solo si está sin conexión.
export function cleanBulb(x, now) {
  const connectivity = CONN.includes(x.connectivity) ? x.connectivity : (x.off ? "offline" : "online");
  return {
    id: String(x.id || "").slice(0, 40), kind: x.kind === "plug" ? "plug" : "light", name: String(x.name || "").slice(0, 40), room: String(x.room || "").slice(0, 40), on: !!x.on,
    off: connectivity === "offline", connectivity, lastSeenAt: cleanSeen(x.lastSeenAt, now),
    brightness: Math.max(0, Math.min(100, Number(x.brightness) || 0)), ct: Number(x.ct) || 0, power: Number(x.power) || 0,
  };
}

// Para decidir si vale la pena escribir en el KV: el consumo y la hora de la última respuesta cambian
// a cada rato y no cuentan como cambio
export const stateSig = (o) => JSON.stringify({ b: ((o && o.bulbs) || []).map((x) => ({ ...x, power: 0, lastSeenAt: 0 })), s: (o && o.schedules) || [] });

// Estado que dice la nube de Shelly para un aparato (x = { online, on, power, brightness, ct })
export function mergeCloud(b, x, now) {
  if (!x) return b;
  b.off = !x.online;
  if (typeof x.online === "boolean") {
    b.connectivity = x.online ? "online" : "offline";
    if (x.online) b.lastSeenAt = now;
  }
  if (x.on !== undefined) { b.on = x.on; b.power = Math.round(x.power || 0); if (x.brightness) b.brightness = x.brightness; if (x.ct) b.ct = x.ct; }
  return b;
}

// ---------- a qué aparatos va una orden (igual que la tablet y devstate.js) ----------
const foldS = (x) => String(x || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
export const MAX_IDS = 40;

// ids explícitos: strings acotados, sin repetir, como mucho MAX_IDS; null si no es una lista
export function cleanIds(ids) {
  if (!Array.isArray(ids)) return null;
  const out = [];
  for (const x of ids) {
    if (typeof x !== "string") continue;
    const id = x.trim().slice(0, 40);
    if (id && !out.includes(id)) out.push(id);
    if (out.length >= MAX_IDS) break;
  }
  return out;
}

// «todas» y las habitaciones son solo luces; un enchufe solo por su nombre o con kind "plug"
export function lightTargets(bulbs, t, kind) {
  const lights = bulbs.filter((b) => b.kind !== "plug"), plugs = bulbs.filter((b) => b.kind === "plug");
  const pool = kind === "plug" ? plugs : kind === "light" ? lights : bulbs;
  if (!t || t === "all" || /^tod/.test(foldS(t))) return kind === "plug" ? [] : lights;
  const byId = bulbs.filter((b) => b.id === t);
  if (byId.length) return byId;
  const f = foldS(t);
  const byRoom = (kind ? pool : lights).filter((b) => foldS(b.room) === f);
  if (byRoom.length) return byRoom;
  let hit = pool.filter((b) => foldS(b.name) === f);
  if (!hit.length) hit = pool.filter((b) => b.name && (foldS(b.name).includes(f) || f.includes(foldS(b.name))));
  return hit;
}

// Con ids: solo esos; con más de uno, nunca enchufes (un solo enchufe por id sí). Si no, lightTargets.
// La usan la conversión de «cambiar» y la ruta por la nube de Shelly.
export function resolveTargets(bulbs, c) {
  const list = bulbs || [];
  if (c && Array.isArray(c.ids)) {
    const want = cleanIds(c.ids) || [];
    const hit = list.filter((b) => want.includes(b.id));
    return hit.length > 1 ? hit.filter((b) => b.kind !== "plug") : hit;
  }
  return lightTargets(list, c && c.target, c && c.kind);
}

// Orden de luces que llega de un celular o de la voz: solo campos conocidos y acotados
export function lightCmd(b) {
  if (!b || typeof b !== "object") return null;
  const T = /^\d{1,2}:\d{2}$/, D = /^(daily|weekdays|weekend|once|((SUN|MON|TUE|WED|THU|FRI|SAT),?){1,7})$/;
  if (b.schedule && typeof b.schedule === "object") {
    const x = b.schedule;
    if (!T.test(String(x.time || "")) || (x.days && !D.test(String(x.days)))) return null;
    return { schedule: { target: String(x.target || "").slice(0, 40), kind: ["plug", "light"].includes(x.kind) ? x.kind : undefined, on: x.on !== false, time: String(x.time), days: String(x.days || "once"), brightness: Number(x.brightness) > 0 ? Math.min(100, Math.round(Number(x.brightness))) : undefined } };
  }
  if (b.unschedule && typeof b.unschedule === "object") {
    const u = { key: String(b.unschedule.key || "").slice(0, 200) };
    if (typeof b.unschedule.enable === "boolean") u.enable = b.unschedule.enable;
    return u.key ? { unschedule: u } : null;
  }
  const c = { target: String(b.target || "all").slice(0, 40) };
  // ids explícitos (celular: «todas» solo con luces en línea de habitaciones desbloqueadas).
  // Una tablet antigua no conoce «ids»: «#ids» no coincide con nada, así que no apaga todo por error.
  if (Array.isArray(b.ids)) {
    const ids = cleanIds(b.ids);
    if (!ids.length) return null;
    c.ids = ids; c.target = "#ids";
  }
  if (b.kind === "plug" || b.kind === "light") c.kind = b.kind;
  if (typeof b.on === "boolean") c.on = b.on;
  if (b.toggle) c.toggle = true;
  if (b.stay) c.stay = true; // ajustar brillo o tono sin prender
  if (Number(b.brightness) > 0) c.brightness = Math.max(1, Math.min(100, Math.round(Number(b.brightness))));
  if (Number(b.ct) > 0) c.ct = Math.max(2700, Math.min(6500, Math.round(Number(b.ct))));
  if (["calida", "neutra", "fria"].includes(b.tone)) c.tone = b.tone;
  // Tiene que haber algo que hacer además de a quién (target/ids, kind y stay no son acciones)
  return Object.keys(c).some((k) => !["target", "ids", "kind", "stay"].includes(k)) ? c : null;
}
