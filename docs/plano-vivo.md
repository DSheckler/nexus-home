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
que el plano de la tablet (el Plano de respaldo sin app es distinto; ver «Límite actual» más abajo).
Se usa en tres lugares, con un «adaptador» que sabe mandar las órdenes:

- Tablet con la app: Casa → «Plano | Habitaciones» (Plano por defecto) y la hoja Luces (`NexusLights.roomsAdapter()`;
  la orden va directo a los aparatos y «Reintentar» consulta el aparato).
- Tablet sin la app (navegador): Habitaciones con los datos que el servidor tiene (`NexusRooms.serverAdapter`).
- Celular, pestaña Luces (por defecto Habitaciones; `serverAdapter` + mensajes en vivo `lightsstate`).
  Como el celular no habla con el aparato, su botón es «Volver a consultar» y dice que pidió el estado al servidor.

En cada tarjeta: resumen en palabras («1 encendida · 1 sin conexión»), candado, mosaicos por aparato con
estado escrito e insignia (verde en línea, gris comprobando, rojo + «!» + «Sin conexión»), y si se sabe,
«sin conexión desde hace X» / «última respuesta hace X» (minutos, horas o días; nunca más preciso).
Brillo y tono solo cambian luces prendidas y en línea (ajustar no prende ninguna). Mantener presionada una
zona libre de la tarjeta, su candado o un aparato desbloquea ese sector; tocar el candado abierto lo bloquea.
Mantener el botón Prender/Apagar o un slider es gesto de ese control: no desbloquea la tarjeta
(`pressable({ ignore })` + `fromControl`). Si una orden a varias luces falla en parte, la tablet dice
«3 de 4 respondieron; 1 no respondió» (`partialMessage`); si fallan todas, el error de siempre.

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

## Tamaño del plano en la tablet (1.41.1)

La hoja Casa tiene su propia clase (`.house-sheet`): casi toda la pantalla (122rem de ancho como máximo
y el alto de la pantalla menos un margen). El selector «Plano | Habitaciones», el aviso y los botones
del plano (Enchufes, Ubicar luces) van en el encabezado; los extras (Plantas, Familia lejos, Vacaciones,
Luces, Sensor, invitados) en una fila compacta abajo. El plano ocupa todo el resto (`.plan-stage`).

`public/js/plangeom.js` (probado en `test/plangeom.test.js`) hace solo cálculos de presentación:

- **Recorte**: el dibujo se ajusta a las habitaciones y luces ubicadas, con un margen pequeño. Si ya
  llenan el lienzo, el recorte es casi nulo. No cambia `plan.rooms` ni `plan.marks`; al arrastrar, la
  conversión pantalla → plano usa `getScreenCTM`, que ya incluye el recorte.
- **«Sin ubicar»** es una franja bajo el plano (no agranda el dibujo). Al ubicar se arrastra desde ahí
  al plano, y una luz del plano arrastrada a la franja vuelve a «Sin ubicar». Vacía y fuera de edición
  no ocupa espacio.
- **Ubicación automática** (luces sin marca con el nombre exacto de una habitación): grilla con la mayor
  separación posible, bajo el nombre y lejos del candado. Las marcas manuales nunca se mueven.
- **Candado** arriba a la derecha; en una habitación angosta, abajo, para no tapar el nombre.
- **Etiquetas** (`labelLayout`, 1.41.3): el nombre (2,0) y el texto de estado (1,7, «Sin conexión» o
  «Comprobando…») se calculan juntos con un respiro mínimo (`BREATH` 0,8 ≈ 6 px en la tablet) con otros
  textos, con lo visible de otras luces (halo, anillo rojo, insignia), con nombres y candados de
  habitación y con los bordes. Se prefiere el bloque «nombre y debajo el estado», del mismo lado del
  punto. En una habitación densa gana el estado: «Sin conexión» va pegado a su luz (en una o dos
  líneas) y el número corto se oculta hasta enfocar o ubicar. Los aparatos con estado se ubican
  primero. Un nombre largo se parte en dos líneas o se corre hacia adentro; a los enchufes no se les
  repite «Enchufe» (solo en el plano; el nombre guardado no cambia). Determinista. El Plano de
  respaldo usa la misma regla.
- **Peso visual**: punto 1,9, halo 3,1 y anillo rojo 2,7 (antes 2,2 · 3,7 · 3,2); la zona de toque
  invisible sigue en 5,5.
- **Habitaciones en baldosas** (1.41.6–1.41.7): solo se dibujan las habitaciones con algún aparato
  (`withDevices`); un baño o recibidor sin aparatos no aparece, ni al mirar ni al ubicar. Cada una
  ocupa una baldosa igual (`grid`): juntas llenan el espacio a la derecha del resumen (4 → 2×2), en
  el orden de lectura de la casa y con un pasillo entre ellas. Cada aparato conserva su posición
  relativa dentro de su habitación. El Plano de respaldo usa las mismas baldosas.
- **Ubicar luces sobre las baldosas** (1.41.7): «Ubicar luces» muestra exactamente las mismas
  baldosas y del mismo tamaño. Al soltar, `grid().unpoint(q)` convierte el punto de la baldosa al
  plano guardado: se toma la fracción dentro del interior útil de la baldosa (4 a los lados, 7 arriba
  para el nombre, 4 abajo; lo de fuera se ajusta al borde) y se lleva a la habitación real, a ≥ 0,5 de
  sus bordes. Solo cambia la marca de la luz soltada. Soltar en el pasillo, en la franja lateral o
  fuera no cambia nada; soltar en «Sin ubicar» (ahora en la franja lateral) quita solo su marca.
  Las baldosas visibles se congelan al entrar: si se mueve el último aparato de una habitación, su
  baldosa sigue hasta tocar «Listo»; después deja de mostrarse. «Nombres» muestra solo las
  habitaciones visibles y no deja usar el nombre de un recinto oculto. Nada se borra del plano guardado.
- **Renombrar habitaciones** (1.41.6): en «Ubicar luces» → «Nombres». Cada nombre es obligatorio,
  único y de hasta 24 letras. Se guarda solo el nombre de la habitación; las luces con nombre
  automático («Cocina 1») pasan a llamarse como la habitación nueva. Una luz sin conexión conserva su
  nombre (se avisa) y puede renombrarse después. El candado de esa habitación sigue al nombre nuevo.
- **Resumen lateral** (`sidePanel`): si el plano es alto o en L y deja una franja libre de al menos
  ~21 rem, a la izquierda aparece un resumen: «X conectados · Y sin conexión», los aparatos sin
  conexión por habitación y una leyenda. El dibujo conserva su tamaño. Tocar un aparato abre el mismo
  aviso con «Reintentar» que tocarlo en el plano: no manda órdenes ni se salta candados. No aparece
  al ubicar luces ni cuando el plano llena la hoja.



Sin la app de la tablet (navegador), **Habitaciones** usa los candados y reglas de esta página, pero el
**Plano de respaldo** (`floorPlan` en `home.js`, aparatos de `/api/devices`) todavía **no tiene candado**:
un toque prende o apaga directo. No tienen las mismas reglas; se corregirá en una tanda posterior.

## Publicar Plano vivo A+B (VERSION 1.41.0) y volver atrás

Las órdenes con ids necesitan la tablet nueva: una tablet con código anterior las ignora (`#ids`),
así que servidor y página deben quedar publicados juntos y la tablet tiene que recargar.

1. **Antes:** anotar la versión actual de Cloudflare (`npx wrangler deployments list`; la primera es la activa).
2. Desplegar **servidor y assets juntos** desde la rama validada (`npx wrangler deploy`; publica `src/` y
   `public/` en el mismo paso). No desplegar desde una copia con cambios sin commit.
3. Dejar la hoja **Casa cerrada** en la tablet (y ninguna otra hoja ni alarma sonando): la tablet consulta
   `/api/health` y recarga sola al ver otra `version`, pero no mientras hay una hoja abierta (`app.js`).
4. **Comprobar que la tablet cargó 1.41.0** antes de probar desde el celular órdenes con ids
   (Habitaciones, «todas»): `/api/health` debe decir `1.41.0` y, en la tablet, Casa debe mostrar el selector
   «Plano | Habitaciones» (la versión anterior no lo tiene).
5. Si algo falla: volver a la versión anotada (`npx wrangler rollback <id-de-versión>`), y **no seguir
   probando órdenes con ids desde el celular** hasta confirmar que el rollback quedó activo y que la tablet
   recargó la versión anterior.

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
