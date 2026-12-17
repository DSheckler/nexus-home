// Primitivas de caché para el backend (bloque B de la 1.42.0).
//
// Todo esto vive en la memoria del isolate de Cloudflare: es una ayuda de
// «mejor esfuerzo» para no repetir trabajo dentro de la misma instancia,
// no una garantía entre instancias. Lo que debe sobrevivir entre isolates
// va en KV (p. ej. powerMonth y el aire/aurora de outdoor.js).
//
// Reglas que se repiten en todo el bloque:
// - Coalescing: N peticiones iguales a la vez = 1 trabajo real.
// - Stale si falla el externo: un dato de hace un rato vale más que un hueco,
//   pero solo dentro de una ventana acotada y marcada como stale cuando el
//   formato lo permite.
// - Los errores no se cachean: el siguiente intento vuelve a probar.

// Ejecuta fn() una sola vez por clave mientras haya una llamada en curso;
// los demás esperan el mismo resultado (o el mismo error).
export function createCoalescer() {
  const inflight = new Map();
  return {
    run(key, fn) {
      const hit = inflight.get(key);
      if (hit) return hit;
      const p = Promise.resolve()
        .then(fn)
        .finally(() => { if (inflight.get(key) === p) inflight.delete(key); });
      inflight.set(key, p);
      return p;
    },
    clear() { inflight.clear(); },
    get size() { return inflight.size; },
  };
}

// Caché en memoria con TTL y ventana stale: pasado el TTL se recarga; si la
// recarga falla y el dato guardado aún está dentro de staleMs, se sirve ese.
export class TtlCache {
  constructor({ ttlMs, staleMs = 0, now = () => Date.now() } = {}) {
    this.ttlMs = ttlMs;
    this.staleMs = Math.max(staleMs, ttlMs);
    this.now = now;
    this.map = new Map(); // key -> { at, data }
    this.coalescer = createCoalescer();
  }

  peek(key) {
    const hit = this.map.get(key);
    return hit ? { data: hit.data, at: hit.at, ageMs: this.now() - hit.at } : null;
  }

  set(key, data) {
    this.map.set(key, { at: this.now(), data });
    return data;
  }

  delete(key) { this.map.delete(key); }
  clear() { this.map.clear(); this.coalescer.clear(); }

  // Devuelve { data, stale }: stale=true solo si se sirvió el dato viejo
  // porque la recarga falló.
  async get(key, loader) {
    const hit = this.map.get(key);
    if (hit && this.now() - hit.at < this.ttlMs) return { data: hit.data, stale: false };
    try {
      const data = await this.coalescer.run(key, loader);
      this.set(key, data);
      return { data, stale: false };
    } catch (e) {
      if (hit && this.now() - hit.at < this.staleMs) return { data: hit.data, stale: true };
      throw e;
    }
  }
}

// Limitador serie con separación mínima entre arranques. Lo usa Shelly
// (1 petición/segundo): antes cada módulo llevaba su propio reloj y dos
// llamadas a la vez podían salir juntas; ahora comparten esta cola.
// Es serie a propósito: la siguiente no arranca hasta que la anterior
// terminó y pasó el intervalo mínimo desde su arranque.
export function createSerialLimiter(minIntervalMs, { now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  let interval = minIntervalMs;
  let lastStart = 0;
  let chain = Promise.resolve();
  return {
    schedule(fn) {
      const run = async () => {
        const wait = lastStart + interval - now();
        if (wait > 0) await sleep(wait);
        lastStart = now();
        return fn();
      };
      const p = chain.then(run, run);
      chain = p.catch(() => {});
      return p;
    },
    // Solo para tests: acortar la espera sin tocar el valor de producción.
    setIntervalMs(ms) { interval = ms; lastStart = 0; },
    get intervalMs() { return interval; },
  };
}

// Ventana deslizante simple (wake, /api/log): como mucho `max` aceptados
// por ventana. No guarda quién: en esta casa hay una tablet y pocos
// celulares, y el objetivo es cortar rachas, no identificar a nadie.
export function createWindowLimiter({ windowMs, max, now = () => Date.now() }) {
  let hits = [];
  return {
    tryAcquire() {
      const t = now();
      hits = hits.filter((x) => t - x < windowMs);
      if (hits.length >= max) return false;
      hits.push(t);
      return true;
    },
    count() {
      const t = now();
      hits = hits.filter((x) => t - x < windowMs);
      return hits.length;
    },
    clear() { hits = []; },
  };
}

// ---------- Caché KV de powerMonth ----------
// La clave vive aquí (y no en consumption.js) para que lightenergy.js pueda
// marcarla sucia sin crear un ciclo de imports consumption <-> lightenergy.
// Entrada: { at, dirty?, data }. `at` manda en la edad; `dirty` significa
// «hubo energía medida nueva»: la vista frecuente puede seguir sirviendo el
// dato, pero la consulta directa (/api/power/month, voz) recalcula.
export const powerMonthCacheKey = (month) => `cache:powerMonth:${month}`;

export async function invalidatePowerMonth(env, month) {
  await env.NEXUS_KV.delete(powerMonthCacheKey(month)).catch(() => {});
}

export async function markPowerMonthStale(env, month) {
  const key = powerMonthCacheKey(month);
  const entry = await env.NEXUS_KV.get(key, "json").catch(() => null);
  if (!entry || !entry.data || entry.dirty) return;
  await env.NEXUS_KV.put(key, JSON.stringify({ ...entry, dirty: true }), { expirationTtl: 6 * 3600 }).catch(() => {});
}
