# Plano vivo (diseño híbrido de Casa)

La sección Casa tendrá tres vistas con el mismo estado: **Plano** (principal en la tablet),
**Habitaciones** (principal en el celular) y **Red** (diagnóstico).

## Estado de cada aparato (`public/js/devstate.js`)

- `power`: `on` | `off` | `unknown`. Si el aparato no contesta es `unknown`: no se afirma que esté
  apagado; `lastPower` guarda lo último que se supo.
- `connectivity`: `online` | `checking` | `offline` | `unknown`, con `lastSeenAt` opcional.
  Una falla pasa por `checking`; dos seguidas, `offline`. Una respuesta vuelve a `online`.
- Compatible con el formato anterior: `off` (tablet) y `online` (nube). La tablet sigue mandando `off`
  al servidor, así el celular funciona igual. `off` es `true` solo con `offline` definitivo.

## Sectores y candados

Un sector por habitación y uno para todos los enchufes. Todo parte bloqueado. Mantener presionado
~0,6 s una habitación, su candado o una luz desbloquea solo ese sector 30 s; usarlo renueva el plazo.
Teclado: foco en el candado o la luz y tecla «L» (o Mayús+Enter).
«Prender/Apagar todas» solo actúa en luces de sectores abiertos que están **en línea** (`online`).
Las que están en «Comprobando…» (`checking`), sin datos (`unknown`) o «Sin conexión» (`offline`) quedan
fuera; se reintentan o se tocan de a una. Los enchufes nunca se apagan en grupo.

«Mantener presionado» sigue un solo dedo (pointerId): el gesto dura hasta que **ese** dedo se levanta
(pointerup, pointercancel o pointerleave). Mientras tanto no empieza otro gesto y el click de un segundo
dedo no cuenta como toque. Tras desbloquear solo se ignora el click de ese mismo gesto; el siguiente toque
funciona normal. Un gesto sin cierre caduca a los 15 s.

## Vista Habitaciones (`public/js/roomsview.js`)

Una tarjeta por habitación (solo luces) y una para los enchufes, con el mismo estado, candados y reglas
que el plano. Se usa en tres lugares, con un «adaptador» que sabe mandar las órdenes:

- Tablet con la app: Casa → «Plano | Habitaciones» (Plano por defecto) y la hoja Luces (`NexusLights.roomsAdapter()`;
  la orden va directo a los aparatos y «Reintentar» consulta el aparato).
- Tablet sin la app (navegador): Habitaciones con los datos que el servidor tiene (`NexusRooms.serverAdapter`).
- Celular, pestaña Luces (por defecto Habitaciones; `serverAdapter` + mensajes en vivo `lightsstate`).
  Como el celular no habla con el aparato, su botón es «Volver a consultar» y dice que pidió el estado al servidor.

En cada tarjeta: resumen en palabras («1 encendida · 1 sin conexión»), candado, mosaicos por aparato con
estado escrito e insignia (verde en línea, gris comprobando, rojo + «!» + «Sin conexión»), y si se sabe,
«sin conexión desde hace X» / «última respuesta hace X» (minutos, horas o días; nunca más preciso).
Brillo y tono solo cambian luces prendidas y en línea (ajustar no prende ninguna). Mantener presionada la
tarjeta, su candado o un aparato desbloquea ese sector; tocar el candado abierto lo bloquea.

Lógica compartida en `devstate.js`: `groupRooms`, `roomSummary`, `seenText`, `sectorOf`, `zoneColor`,
`cleanIds`, `idsTargets` (probados en `test/rooms.test.js`).

## Órdenes con ids

Habitaciones manda `{ ids: [...], on | brightness | ct, stay }`. Reglas, iguales en tablet, servidor y nube:
ids como strings de hasta 40 caracteres, sin repetir, máximo 40; **con más de un id nunca se incluyen
enchufes** (un solo enchufe por id sí). El servidor (`lightCmd`, `resolveTargets` en `src/lightstate.js`)
marca la orden con `target: "#ids"`: una tablet con código antiguo no encuentra ese nombre y no hace nada
(en vez de tratarla como «todas»). La ruta por la nube de Shelly usa el mismo `resolveTargets`.

La voz no cambia: «apaga la cocina» sigue usando `target` y puede intentar luces en «Comprobando…» o sin
datos, porque la orden es explícita.

Servidor: `POST /api/lights/state` guarda `connectivity` (solo online|checking|offline|unknown) y
`lastSeenAt` (número entre hace ~400 días y +5 min); `off` sigue para el celular. `GET /api/lights`,
al refrescar desde la nube de Shelly, actualiza `connectivity`, `off` y `lastSeenAt`
(`src/lightstate.js`, probado en `test/lightstate.test.js`).

## Tandas

- **A + B mínima (hecha):** estado normalizado, candado dentro de cada habitación del plano de la tablet,
  mantener presionado, insignia verde/roja con «Sin conexión», aviso con «Reintentar».
- **B (hecha):** vista Habitaciones (tablet, tablet sin app y celular) con los mismos componentes,
  órdenes con ids validadas en tablet, servidor y nube, y la hoja Luces sin la barra de candados.
- **C:** vista Red (diagnóstico: última respuesta, intentos, IP local).
- **D:** intención pendiente «Encender cuando vuelva» (no implementada). Reglas para hacerla:
  explícita (la pide la persona en el aviso de sin conexión), con vencimiento (p. ej. 10 min),
  se aplica **una sola vez** cuando el aparato pasa a `online` y después se borra; se ve en el plano
  como «Se encenderá al volver · vence 21:40» y se puede cancelar. Nunca para enchufes en grupo.
