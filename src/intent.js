// Plan del asistente por intención (bloque B 1.42.0).
//
// Antes, toda pregunta que no resolvía quick.js iba al modelo grande con el
// contexto completo (clima, agenda 7 días, alarmas, casa, dispositivos,
// fechas 45 días), TODAS las herramientas y hasta 6 vueltas. Ahora se
// clasifica la frase y se manda solo lo que esa intención necesita:
//
// - Herramientas y contexto del grupo (o la unión si hay varias intenciones).
// - Cap de vueltas: 2 conversación/clima simple, 3 una intención, 4 varias
//   o ambiguo. Y cap de herramientas ejecutadas por turno.
// - Modelo menor (gpt-oss-20b, el mismo que ya traduce avisos SMHI) SOLO
//   para conversación general sin herramientas y clima simple con el dato
//   en contexto. Todo lo que cambia la casa, borra, programa o encadena
//   sigue en el modelo grande. Si el menor falla, assistant.js reintenta
//   una vez con el grande antes de ejecutar ninguna herramienta.
// - Sin intención clara y sin ser conversación general: ambiguo = todo,
//   como antes. Preferimos gastar de más a dejar al modelo sin la
//   herramienta que necesitaba.

const fold = (t) => String(t || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

const GROUPS = [
  {
    name: "clima",
    re: /\b(clima|temperatura|grados|lluvia|llover|llueve|nieve|nevar|nieva|viento|pronostico|abrigo|paraguas|amanecer|atardecer|frio|calor|tormenta|hielo)\b|\bque tiempo (hace|hara|hay)\b/,
    tools: ["consultar_clima"],
    context: ["clima", "warnings"],
  },
  {
    name: "agenda",
    re: /\b(agenda|calendario|evento|reunion|cita|dentista|medico|clase|entrenamiento|partido)\b|\bque (tengo|tenemos|hay) (manana|el|este|esta)\b|\bagenda(me|r)?\b/,
    tools: ["consultar_agenda", "crear_evento", "modificar_evento", "borrar_evento"],
    context: ["agenda", "fechas"],
  },
  {
    name: "alarmas",
    re: /\b(alarma|despertador|temporizador|timer|recordatorio|recuerdame|despiertame)\b|\bavisame (en|dentro|a las)\b/,
    tools: ["consultar_alarmas", "crear_alarma", "modificar_alarma", "borrar_alarma", "crear_temporizador", "cancelar_temporizador", "crear_recordatorio", "ver_recordatorios", "borrar_recordatorio"],
    context: ["alarmas", "timers"],
  },
  {
    name: "compra",
    re: /\b(lista de compras|lista del super|supermercado|boleta|boletas)\b|\b(agrega|anade|pon|quita|saca|borra)\b[^.]*\b(lista|compra)\b|\bque hay en la lista\b|\bgasto (del|en el) super\b|\bcomprar\b/,
    tools: ["anadir_compra", "ver_compra", "quitar_compra", "gasto_super"],
    context: [],
  },
  {
    name: "notas",
    re: /\b(nota|notas|recado|recados|mensaje)\b|\bdile a\b|\bquien esta en casa\b|\besta(n)? en casa\b/,
    tools: ["dejar_nota", "borrar_nota", "dejar_recado", "quien_en_casa"],
    context: ["notes"],
  },
  {
    name: "energia",
    re: /\b(precio de la luz|luz barata|luz cara|cuesta la luz|factura de la luz|cuanto (gastamos|consumimos|gasta|consume)|consumo de (la casa|electricidad)|kilovatios|kwh|lavadora|lavaloza|secadora)\b/,
    tools: ["avisar_luz_barata", "ver_luces"],
    context: ["power"],
  },
  {
    name: "luces",
    re: /\b(luces|lampara|lamparas|ampolleta|ampolletas|enchufe|enchufes|brillo)\b|\b(prende|enciende|apaga) la luz\b|\bluz (de|del|en)\b|\btono (calido|calida|neutro|neutra|frio|fria)\b/,
    tools: ["luces", "programar_luz", "ver_luces", "estado_casa", "controlar_dispositivo"],
    context: ["dispositivos"],
  },
  {
    name: "tele",
    re: /\b(tele|television|youtube|netflix|disney|spotify|musica|video|volumen|pausa|pelicula|serie)\b|\bpon (una cancion|musica|a)\b/,
    tools: ["tele", "abrir_musica"],
    context: [],
  },
  {
    name: "fechas",
    re: /\b(cumpleanos|aniversario|fecha importante|fechas importantes)\b/,
    tools: ["guardar_fecha", "borrar_fecha", "ver_fechas"],
    context: ["fechas"],
  },
  {
    name: "menu",
    re: /\b(menu|cena|cenamos|cenar|almuerzo|comida|comemos|receta|cocinar|cocinemos|ingredientes)\b|\bque (comemos|cenamos|hay de comer)\b/,
    tools: ["ver_menu", "poner_menu", "menu_a_compra", "mostrar_receta"],
    context: [],
  },
  {
    name: "plantas_tareas",
    re: /\b(planta|plantas|regar|riego|tarea|tareas|basura|reciclaje)\b|\ba quien le toca\b/,
    tools: ["ver_plantas", "regar_plantas", "ver_tareas", "crear_tarea", "tarea_hecha", "borrar_tarea"],
    context: ["garbage"],
  },
  {
    name: "casa",
    re: /\b(colegio|escuela|vacaciones|viaje|viajamos)\b/,
    tools: ["ver_colegio", "modo_vacaciones", "quitar_vacaciones", "quien_en_casa"],
    context: [],
  },
  {
    name: "resumen",
    re: /\b(resumen|ponme al dia|novedades)\b/,
    tools: ["resumen_del_dia"],
    context: [],
  },
  {
    name: "panel",
    re: /\b(modo noche|pantalla|panel)\b/,
    tools: ["modo_noche"],
    context: [],
  },
];

// Conversación general: no necesita datos de la casa ni herramientas.
const GENERAL = /\b(chiste|cuentame|explica|explicame|que es|que significa|quien fue|quien es|traduce|como se dice|historia|poema|adivinanza|cuento|opinion|recomiendame (un libro|una pelicula|una serie))\b/;
// Depende de lo hablado antes: sin contexto completo el modelo adivina.
const DEPENDENT = /^(y )?(eso|ese|esa|esto|lo mismo|hazlo|haz eso|cambialo|borralo|quitalo|ponlo|si|no|vale|ok|dale|mejor el otro|el otro|la otra)\b/;
const COMPLEX = /\b(borra|borrar|elimina|eliminar|quita|quitar|cancela|cancelar|modifica|modificar|cambia|cambiar|programa|programar|receta|menu de la semana|vacaciones)\b/;

export const ALL_CONTEXT = ["clima", "agenda", "alarmas", "timers", "garbage", "notes", "power", "warnings", "fechas", "dispositivos"];

// Devuelve el plan del turno. tools/context en null = todo (ambiguo).
export function planAssistant(text, { history = [] } = {}) {
  const q = fold(text).trim();
  const hits = GROUPS.filter((g) => g.re.test(q));
  const dependent = DEPENDENT.test(q) && (history.length > 0 || q.split(/\s+/).length <= 4);

  if (!hits.length && !dependent && GENERAL.test(q) && q.length <= 200) {
    return { intents: ["general"], tools: [], context: [], maxSteps: 2, maxToolCalls: 0, smallModel: true, ambiguous: false };
  }
  if (!hits.length || dependent) {
    return { intents: hits.map((g) => g.name), tools: null, context: null, maxSteps: 4, maxToolCalls: 12, smallModel: false, ambiguous: true };
  }

  const tools = [...new Set(hits.flatMap((g) => g.tools))];
  const context = [...new Set(hits.flatMap((g) => g.context))];
  const single = hits.length === 1;
  // Modelo menor solo clima simple: el dato va en contexto y la herramienta
  // es de lectura. Nada que cambie la casa pasa por el modelo menor.
  const smallModel = single && hits[0].name === "clima" && !COMPLEX.test(q) && q.length <= 140;
  return {
    intents: hits.map((g) => g.name),
    tools,
    context,
    maxSteps: smallModel ? 2 : single ? 3 : 4,
    maxToolCalls: single ? 8 : 12,
    smallModel,
    ambiguous: false,
  };
}
