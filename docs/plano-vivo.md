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
«Prender/Apagar todas» solo actúa en luces de sectores abiertos que contestan; los enchufes nunca
se apagan en grupo.

## Tandas

- **A + B mínima (hecha):** estado normalizado, candado dentro de cada habitación del plano de la tablet,
  mantener presionado, insignia verde/roja con «Sin conexión», aviso con «Reintentar».
- **B:** vista Habitaciones (tablet y celular) con los mismos componentes.
- **C:** vista Red (diagnóstico: última respuesta, intentos, IP local).
- **D:** intención pendiente «Encender cuando vuelva» (no implementada). Reglas para hacerla:
  explícita (la pide la persona en el aviso de sin conexión), con vencimiento (p. ej. 10 min),
  se aplica **una sola vez** cuando el aparato pasa a `online` y después se borra; se ve en el plano
  como «Se encenderá al volver · vence 21:40» y se puede cancelar. Nunca para enchufes en grupo.
