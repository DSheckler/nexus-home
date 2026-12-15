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
