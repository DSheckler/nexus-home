# Backend 1.42.0 (bloque B): contrato para el panel

Cambios solo en `src/` (sin `public/` ni `VERSION`). Todo lo nuevo es
aditivo o cacheado: el panel actual sigue funcionando sin cambios.

## `/api/home`

- Sin `?part` (o `part` desconocido): respuesta completa de siempre, con
  los mismos campos. Extra aditivo: `part: "full"` y `slowAt` (ms epoch de
  cuándo se calculó la parte lenta). La parte lenta sale de caché (5 min en
  el isolate) y `powerMonth` de su caché KV: ya no hay cálculo pesado en
  cada refresco.
- `?part=core`: solo lo frecuente y barato (KV): `timers, shopping, notes,
  garbage, settings, dates, reminders, chores, plants, menu, school,
  abroad, presence, errands, ai`, más `part: "core"` y `now`. Sin externos.
- `?part=slow`: solo `power, warnings, air, aurora, season, shopSuggest,
  receipts, powerMonth`, más `part: "slow"`, `slowAt` y `now`
  (`slowStale: true` solo si se sirvió lo guardado porque algo falló).
- Los campos de la otra parte **se omiten** (no van en `null`): el cliente
  fusiona con lo que ya tenía, `{...previo, ...core}`. Patrón sugerido:
  core frecuente / al reconectar, slow cada 5 min o al abrir Energía/Clima.

## `powerMonth`

- Caché KV `cache:powerMonth:<AAAA-MM>`: fresco 2 h, stale hasta 6 h.
- Se invalida al anotar/borrar una lectura y al cambiar los equipos.
- La energía medida por los Shelly lo marca `dirty`: `/api/power/month` y la
  voz recalculan; `/api/home` sigue sirviendo lo guardado dentro de la
  ventana fresca. Abrir Energía/Luz debe pedir `/api/power/month` para el
  detalle al día, como ya hace.

## Luces / Shelly

- Estado de la nube cacheado 20 s por aparato y coalescido, compartido
  entre plano y dispositivos configurados; un solo limitador serie de
  1 petición/segundo para toda la nube de Shelly. Una orden que obedece
  invalida su aparato: el siguiente estado confirma de verdad.
- `GET /api/lights?part=state`: solo el estado guardado
  (`bulbs`, `schedules`, `cloud`, `part: "state"`), sin esperar a la nube
  ni al resumen de energía. Casa puede pintar con esto y pedir el completo
  después; la potencia/energía va diferida a ese segundo pedido (el
  completo no cambia de formato). `energySummary` además se cachea 60 s en
  el servidor y se invalida con cada reporte de la tablet.
- La potencia instantánea (`bulbs[].power`) no se separó del estado: viene
  en la misma respuesta de la nube que on/off/conexión, así que separarla
  no ahorraba pedidos; el ahorro está en la caché de 20 s y en `part=state`.

## Clima, exterior, precio, avisos

- Portada y detalle de clima salen de una sola descarga compartida
  (10 min, coalescing); si Open-Meteo falla se sirve el último pronóstico
  hasta 6 h con `stale: true` aditivo. La observación SMHI se comparte.
- Aire/aurora: KV 1 h fresco, stale 3 h, coalescing. `/api/outdoor` sigue
  existiendo tal cual (diagnóstico bajo demanda, caché HTTP 5 min), pero ya
  no forma parte del snapshot frecuente: va en el slow.
- Precio de la luz y avisos SMHI: coalescing y stale acotado (precio solo
  del mismo día; avisos solo si no vencieron).

## Asistente

- Contexto, herramientas y guía del system por intención (`src/intent.js`);
  varias intenciones unen grupos y lo ambiguo conserva todo, como antes.
- Cap de vueltas modelo→herramientas: 2 conversación/clima simple, 3 una
  intención, 4 varias/ambiguo (antes 6 siempre), y cap de herramientas por
  turno (8/12).
- Modelo menor `gpt-oss-20b` solo para conversación general sin
  herramientas y clima simple de lectura, con reintento único al grande si
  falla antes de ejecutar herramientas. `ASSISTANT_MODEL` sigue mandando
  sobre todo esto. Nada que cambie la casa pasa por el modelo menor.

## Wake y log

- Wake en el servidor: 1 fragmento en análisis (antes 2 en paralelo solo
  limitados en el cliente), hueco mínimo 1,5 s, tope 15/10 min, audio wake
  máximo 512 KB. Rechazado por racha: `200 {ok:true, text:"", skipped:
  "busy"|"gap"|"rate"}` — nunca 429, que la tablet lee como cuota agotada.
  El cliente puede bajar su paralelismo a 1 y su tope a 15 sin perder nada.
- `/api/log`: repetido exacto dentro de 5 min responde `{ok:true,
  deduped:true}` sin escribir KV; tope 20 distintos/min (`dropped:true`).
  Lo esporádico se guarda al momento, como antes.
- Cuota IA: neuronas pequeñas (wake/STT) se agrupan hasta 20 antes de
  escribir KV; la lectura se cachea 30 s contando lo pendiente. Si el
  isolate muere con algo pendiente, se pierden <20 neuronas de conteo.

## Datos y compatibilidad

- Sin cambios de formato guardado ni migraciones. Claves KV nuevas, solo
  caché: `cache:powerMonth:<mes>` (las de aire/aurora ya existían).
- Sin secretos nuevos ni tocados. Las cachés en memoria son por isolate
  (mejor esfuerzo entre instancias); lo compartido de verdad va en KV.
- Diferido a propósito: separar potencia instantánea del estado (no ahorra
  pedidos, ver arriba) y caché de agenda (fuera del alcance del bloque B;
  el asistente ya pide agenda solo cuando la intención la necesita).
