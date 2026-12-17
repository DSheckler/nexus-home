// Puertas de racha en el servidor (bloque B 1.42.0): wake word y /api/log.
//
// Viven en la memoria del isolate (mejor esfuerzo entre instancias): la
// tablet ya limita en el cliente, esto es la segunda barrera para que un
// cliente ruidoso o una racha de errores no queme cuota de Whisper ni
// escrituras KV. Nunca devuelven 429: el cliente de wake interpreta 429
// como «cuota agotada hasta mañana», así que un fragmento rechazado por
// racha se responde como texto vacío con skipped, y se ignora en silencio.

import { createWindowLimiter } from "./cache.js";

// Wake: un solo fragmento en análisis (antes 2 en paralelo), hueco mínimo
// entre arranques y tope por ventana (antes 20/10 min solo en el cliente).
export function createWakeGate({ maxPerWindow = 15, windowMs = 10 * 60 * 1000, minGapMs = 1500, now = () => Date.now() } = {}) {
  const window = createWindowLimiter({ windowMs, max: maxPerWindow, now });
  let inflight = false;
  let lastStart = 0;
  return {
    tryStart() {
      if (inflight) return { ok: false, reason: "busy" };
      if (now() - lastStart < minGapMs) return { ok: false, reason: "gap" };
      if (!window.tryAcquire()) return { ok: false, reason: "rate" };
      inflight = true;
      lastStart = now();
      return { ok: true };
    },
    finish() { inflight = false; },
    reset() { inflight = false; lastStart = 0; window.clear(); },
  };
}
export const wakeGate = createWakeGate();

// /api/log: el mismo error repetido no escribe KV cada vez (dedupe 5 min) y
// hay un tope de entradas distintas por minuto. Lo esporádico se guarda al
// momento, como antes: el diagnóstico no se pierde en un buffer.
export function createClientLogGate({ dedupeMs = 5 * 60 * 1000, maxPerMinute = 20, now = () => Date.now() } = {}) {
  const window = createWindowLimiter({ windowMs: 60 * 1000, max: maxPerMinute, now });
  const seen = new Map(); // firma -> cuándo se guardó
  return {
    accept(entry) {
      const t = now();
      for (const [sig, at] of seen) if (t - at >= dedupeMs) seen.delete(sig);
      const sig = JSON.stringify(Object.entries(entry || {}).sort(([a], [b]) => (a < b ? -1 : 1)));
      if (seen.has(sig)) return { ok: false, deduped: true };
      if (!window.tryAcquire()) return { ok: false, dropped: true };
      seen.set(sig, t);
      if (seen.size > 200) seen.delete(seen.keys().next().value);
      return { ok: true };
    },
    reset() { seen.clear(); window.clear(); },
  };
}
export const clientLogGate = createClientLogGate();
