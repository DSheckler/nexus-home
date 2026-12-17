// Contador diario de "neuronas" de Workers AI (cuota gratuita: 10.000/día, se reinicia 00:00 UTC).
// Sirve para pasar a la voz de la tablet antes de agotar la cuota.

export const DAILY_FREE = 10000;
// La voz natural es lo que más gasta (≈60 % ayer); se corta antes para que el
// asistente (texto + comprensión) siga funcionando todo el día.
export const VOICE_LIMIT = 5000; // a partir de aquí, la voz natural se desactiva hasta mañana

const key = () => "usage:" + new Date().toISOString().slice(0, 10);

// Lectura cacheada 30 s en el isolate: el snapshot core y la puerta de wake
// preguntan seguido y la cuota no cambia tan rápido. Lo pendiente de agrupar
// (abajo) siempre suma encima, así el total local no se queda corto.
let baseCache = { key: "", at: 0, value: 0 };
// Neuronas pequeñas acumuladas sin escribir en KV todavía (wake: 2 por
// fragmento; antes era una lectura+escritura KV por fragmento).
let pending = { key: "", neurons: 0 };

export async function getUsage(env) {
  const k = key();
  const extra = pending.key === k ? pending.neurons : 0;
  if (baseCache.key === k && Date.now() - baseCache.at < 30 * 1000) return baseCache.value + extra;
  const value = Number(await env.NEXUS_KV.get(k)) || 0;
  baseCache = { key: k, at: Date.now(), value };
  return value + extra;
}

async function writeUsage(env, k, add) {
  const current = Number(await env.NEXUS_KV.get(k)) || 0;
  const value = Math.round(current + add);
  await env.NEXUS_KV.put(k, String(value), { expirationTtl: 3 * 86400 });
  baseCache = { key: k, at: Date.now(), value };
}

// addUsage(env, n): escritura inmediata, como siempre (asistente, TTS).
// addUsage(env, n, { batchBelow: 20 }): si n es pequeño se acumula en memoria
// y solo se escribe al juntar batchBelow o en la próxima escritura inmediata.
// Lo no escrito si el isolate muere está acotado a < batchBelow neuronas y
// getUsage lo cuenta mientras tanto en este isolate.
export async function addUsage(env, neurons, { batchBelow = 0 } = {}) {
  if (!neurons) return;
  const k = key();
  if (batchBelow && neurons < batchBelow) {
    if (pending.key !== k) pending = { key: k, neurons: 0 };
    pending.neurons += neurons;
    if (pending.neurons < batchBelow) return;
    const amount = pending.neurons;
    pending = { key: k, neurons: 0 };
    await writeUsage(env, k, amount);
    return;
  }
  const extra = pending.key === k ? pending.neurons : 0;
  pending = { key: k, neurons: 0 };
  await writeUsage(env, k, neurons + extra);
}

// Solo para tests.
export const _test = {
  reset() { baseCache = { key: "", at: 0, value: 0 }; pending = { key: "", neurons: 0 }; },
  pending: () => ({ ...pending }),
};
