import { energySummary } from "./lightenergy.js";
// Respuestas directas sin IA para las preguntas más habituales.
// Son instantáneas y no gastan cuota. Si la frase no encaja claramente, devuelve null
// y responde el asistente con IA como siempre.

import { getWeather, getWeatherDetail } from "./weather.js";
import { getAgenda } from "./calendar.js";
import * as H from "./household.js";
import { getPower, nextAlarmText } from "./extras.js";
import { config } from "./config.js";
import { powerMonthText } from "./consumption.js";
import * as P from "./planner.js";
import * as L from "./life.js";
import { getAir, getAurora } from "./outdoor.js";
import * as S from "./smart.js";

// Países habituales → zona horaria (para "¿qué hora es en Chile?")
const ZONES = {
  chile: "America/Santiago", santiago: "America/Santiago", argentina: "America/Argentina/Buenos_Aires", "buenos aires": "America/Argentina/Buenos_Aires",
  espana: "Europe/Madrid", madrid: "Europe/Madrid", mexico: "America/Mexico_City", colombia: "America/Bogota", peru: "America/Lima",
  uruguay: "America/Montevideo", venezuela: "America/Caracas", ecuador: "America/Guayaquil", bolivia: "America/La_Paz", paraguay: "America/Asuncion",
  cuba: "America/Havana", brasil: "America/Sao_Paulo", "nueva york": "America/New_York", londres: "Europe/London", "estados unidos": "America/New_York",
};
const fShort = new Intl.DateTimeFormat("es-CL", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
const dayText = (key) => fShort.format(new Date(key + "T12:00:00Z"));

const TZ = "Europe/Stockholm";
const fHour = new Intl.DateTimeFormat("es-CL", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: TZ });
const kr = (v) => String(v.toFixed(2)).replace(".", ",");

// Números escritos con palabras (Whisper suele poner cifras, pero no siempre)
const NUM = {
  un: 1, uno: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10,
  once: 11, doce: 12, trece: 13, catorce: 14, quince: 15, dieciseis: 16, diecisiete: 17, dieciocho: 18, diecinueve: 19,
  veinte: 20, veinticinco: 25, treinta: 30, cuarenta: 40, cuarenta_y_cinco: 45, cincuenta: 50, sesenta: 60, noventa: 90,
};
const num = (w) => (/^\d+$/.test(w) ? Number(w) : NUM[w.replace(/ /g, "_")]);

// Frase "limpia": minúsculas, sin tildes, sin "oye nexus", sin signos y sin coletillas
// de cortesía ("me puedes decir…", "oye, dime…"), para que casen más formas de preguntar
const POLITE = /^((me )?(puedes|podrias) decir(me)?|(puedes|podrias) (mirar|ver)|dime|sabes|quiero saber|una pregunta|oye|ey|hey|nexus|nexos|lexus|y|vale|bueno|a ver) /;
function clean(q) {
  let s = q.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/[¿?¡!.,;:]/g, " ").replace(/\s+/g, " ").trim()
    .replace(/ (nexus|por favor|porfa)$/, "").trim();
  for (let i = 0; i < 4 && POLITE.test(s); i++) s = s.replace(POLITE, "");
  return s;
}
const words = (q) => q.split(" ").length;
const ORIGINAL = { text: "" }; // la frase original de la petición en curso
const fDate = new Intl.DateTimeFormat("es-CL", { weekday: "long", day: "numeric", month: "long", timeZone: TZ });
const WX = /\b(tiempo|clima|temperatura|grados|frio|calor|abrigo)\b/;
const WET = /\b(llover|llovera|llueve|lluvia|nevar|nevara|nieva|nieve|paraguas)\b/;
const NOT_WX = /\b(temporizador|alarma|recuerda|recuerdame|avisa|avisame|cuanto tiempo|queda|falta|tarda|hace cuanto|semana|pasado manana)\b/;

// Luces: a qué ampolletas se refiere la frase, según los nombres que reporta la tablet
// kind "plug" = enchufes; si no, solo luces (los enchufes nunca se prenden o apagan en grupo)
async function lightTarget(env, raw, kind) {
  const st = await env.NEXUS_KV.get("lights", "json");
  const plug = kind === "plug";
  const bulbs = ((st && st.bulbs) || []).filter((b) => (b.kind === "plug") === plug);
  if (!bulbs.length) return { err: plug ? "Todavía no hay enchufes conectados a NEXUS." : "Todavía no hay luces conectadas a NEXUS." };
  const r = String(raw || "").replace(/^(la|el|los|las) /, "").trim();
  if (plug) {
    const f = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
    const n = (s) => f(s).replace(/^enchufe (de |del |de la )?/, "");
    const hit = r ? bulbs.find((b) => f(b.name) === r || n(b.name) === r) || bulbs.find((b) => b.name && (n(b.name).includes(r) || r.includes(n(b.name))))
      : bulbs.length === 1 ? bulbs[0] : null;
    if (!hit) return { err: (r ? `No encuentro el enchufe «${originalTail(ORIGINAL.text, r) || r}».` : "¿Cuál enchufe?") + ` Los que tengo son: ${bulbs.map((b) => b.name || "sin nombre").join(", ")}.` };
    const nm = hit.name || "";
    return { target: hit.id, label: /^enchufe/i.test(nm) ? "el " + nm.charAt(0).toLowerCase() + nm.slice(1) : "el enchufe " + nm, kind: "plug", bulbs: [hit] };
  }
  if (!r || /^(todas?|todo|toda la casa|la casa|casa)$/.test(r)) return { target: "all", label: "las luces", bulbs };
  const f = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  const rooms = [...new Set(bulbs.map((b) => b.room).filter(Boolean))];
  const names = [...new Set(bulbs.map((b) => b.name).filter(Boolean))];
  const room = rooms.find((n) => f(n) === r);
  if (room) {
    const mine = bulbs.filter((b) => b.room === room);
    return { target: room, label: (mine.length > 1 ? "las luces de " : "la luz de ") + room, bulbs: mine };
  }
  const hit = names.find((n) => f(n) === r) || rooms.find((n) => f(n).includes(r) || r.includes(f(n))) || names.find((n) => f(n).includes(r) || r.includes(f(n)));
  // Si no es una ampolleta puede ser un enchufe con luces («Luces balcón», la guirnalda del árbol…)
  if (!hit) {
    const plugs = ((st && st.bulbs) || []).filter((b) => b.kind === "plug" && b.name);
    const g = (s) => f(s).replace(/^(enchufe|luces|luz) (de la |del |de |en el |en la |en )?/, "");
    const p = plugs.find((b) => f(b.name) === r || g(b.name) === r) || plugs.find((b) => g(b.name).includes(r) || r.includes(g(b.name)) || f(b.name).split(" ").includes(r));
    if (p) return { target: p.id, label: /^(enchufe|luces|luz)/i.test(p.name) ? p.name.charAt(0).toLowerCase() + p.name.slice(1) : "el enchufe " + p.name, kind: "plug", bulbs: [p] };
  }
  if (!hit) return { err: `No encuentro una luz llamada «${originalTail(ORIGINAL.text, r) || r}».` + (rooms.length || names.length ? ` Las que tengo son: ${(rooms.length ? rooms : names).join(", ")}.` : " Pónganles nombre en Casa → Luces.") };
  const mine = bulbs.filter((b) => b.name === hit || b.room === hit);
  return { target: hit, label: (mine.length > 1 ? "las luces de " : "la luz de ") + hit, bulbs: mine };
}

// Temporizadores: "pon un temporizador de 5 minutos", "avísame dentro de 10 minutos para la pasta"…
function timerIntent(re, amountAt, labelAt) {
  return {
    re,
    run: async (m, env, changed) => {
      const secs = parseDuration(m[amountAt] || "");
      if (!secs) return null; // "pon una alarma a las 7" → que lo haga la IA
      const label = (m[labelAt] || "").trim();
      await H.createTimer(env, { seconds: secs, label: label || undefined });
      changed.home = true;
      return `Temporizador de ${sayDuration(secs)}${label ? ` para ${label}` : ""} en marcha.`;
    },
  };
}

const INTENTS = [
  // ---------- hora ----------
  { re: /^(que hora es|que horas son|que hora tenemos|me dices la hora|dime la hora|la hora)( ahora)?$/, run: async () => `Son las ${fHour.format(new Date())}.` },

  // ---------- fecha ----------
  {
    re: /^(que dia es( hoy)?|a que (dia )?estamos( hoy)?|que fecha es( hoy)?|cual es la fecha( de hoy)?|en que dia estamos)$/,
    run: async () => `Hoy es ${fDate.format(new Date())}.`,
  },

  // ---------- cortesía (sin gastar IA) ----------
  { re: /^(gracias|muchas gracias|vale gracias|ok gracias|genial gracias|perfecto gracias)$/, run: async () => "De nada." },
  { re: /^(hola|hola que tal)$/, run: async () => "¡Hola! ¿En qué te ayudo?" },

  // ---------- tiempo de mañana ----------
  {
    test: (q) => (WX.test(q) || WET.test(q)) && /\bmanana\b/.test(q) && !NOT_WX.test(q) && words(q) <= 9,
    run: async () => {
      const d = await getWeatherDetail();
      const t = d.days[1];
      if (!t) return null;
      const rain = t.rainProb >= 50 ? ` Probabilidad de lluvia: ${t.rainProb} por ciento.` : "";
      return `Mañana se espera ${t.text.toLowerCase()}, entre ${t.min} y ${t.max} grados.${rain}`;
    },
  },

  // ---------- lluvia hoy ----------
  {
    test: (q) => WET.test(q) && !/\bmanana\b/.test(q) && !NOT_WX.test(q) && words(q) <= 9,
    run: async () => {
      const d = await getWeatherDetail();
      const nowH = d.now.time.slice(11, 13);
      const wet = d.days[0].hours.filter((x) => x.h >= nowH && x.rainProb >= 50);
      if (!wet.length) return `No se espera lluvia el resto del día: probabilidad máxima de ${Math.max(0, ...d.days[0].hours.filter((x) => x.h >= nowH).map((x) => x.rainProb))} por ciento.`;
      return `Sí, es probable a partir de las ${wet[0].h}:00, con un ${wet[0].rainProb} por ciento. Mejor lleva paraguas.`;
    },
  },

  // ---------- tiempo ahora ----------
  {
    test: (q) => WX.test(q) && !/\bmanana\b/.test(q) && !NOT_WX.test(q) && words(q) <= 8,
    run: async () => {
      const w = await getWeather();
      const feels = w.now.feels < w.now.temp - 2 ? `, con sensación de ${w.now.feels}` : "";
      return `Ahora hay ${w.now.temp} grados en ${config().city}${feels}, ${w.now.text.toLowerCase()}. Hoy, entre ${w.today.min} y ${w.today.max} grados.`;
    },
  },

  // ---------- temporizador ----------
  timerIntent(/^(pon|ponme|crea|programa|inicia|activa|empieza)( un| una)? (temporizador|timer|cronometro|alarma) (de )?(.+?)( para (.+))?$/, 5, 7),
  timerIntent(/^(avisame|recuerdame|llamame) (en|dentro de) (.+?)( para (.+))?$/, 3, 5),
  timerIntent(/^(temporizador|timer|cronometro) (de )?(.+?)( para (.+))?$/, 3, 5),

  // ---------- programar luces y enchufes (lo guarda cada equipo Shelly) ----------
  // "prende las luces del balcón a las 20:00", "enciende el enchufe del salón a las 9 am todos los días"
  { re: /^(programa |programar )?(que )?(prende|prender|enciende|encender|apaga|apagar|se prenda|se prendan|se encienda|se enciendan|se apague|se apaguen) (.+?) a las (\d{1,2})( (\d{2}))?( (de la manana|de la tarde|de la noche|am|pm|horas))?( (todos los dias|cada dia|de lunes a viernes|los dias de semana|entre semana|los fines de semana|el fin de semana|los sabados y domingos|solo hoy|hoy|manana|una vez))?$/, run: async (m, env, changed) => {
    const on = !/apag/.test(m[3]);
    let h = Number(m[5]);
    const mm = Number(m[7] || 0);
    const ap = m[9] || "";
    if (/tarde|noche|pm/.test(ap) && h < 12) h += 12;
    if (/manana|am/.test(ap) && h === 12) h = 0;
    if (h > 23 || mm > 59) return null;
    const dd = m[11] || "";
    const days = /todos|cada/.test(dd) ? "daily" : /lunes a viernes|semana$|entre semana/.test(dd) && !/fines?|fin de/.test(dd) ? "weekdays" : /fin|sabados/.test(dd) ? "weekend" : "once";
    let what = m[4];
    const plug = /\benchufe/.test(what);
    what = plug ? what.replace(/^(el |los )?enchufes? ?(de la |del |de |en )?/, "") : what.replace(/^(la |las )?(luz|luces|lampara|lamparas|ampolleta|ampolletas) ?(de la |del |de |en el |en la |en )?/, "");
    const t = await lightTarget(env, what, plug ? "plug" : undefined);
    if (t.err) return t.err;
    if (!plug && t.target === "all") return "Para programar, dime qué luz o habitación. Por ejemplo: prende las luces del salón a las 20:00.";
    const time = `${String(h).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
    changed.lights = { schedule: { target: t.target, kind: plug || t.kind === "plug" ? "plug" : "light", on, time, days } };
    const when = { daily: "todos los días", weekdays: "de lunes a viernes", weekend: "los sábados y domingos", once: "" }[days];
    return `Listo, ${on ? "prendo" : "apago"} ${t.label} ${when ? when + " " : ""}a las ${time}.${days === "once" ? " Solo esta vez; si lo quieres siempre, di «todos los días»." : ""}`;
  } },
  // "prende el enchufe del salón", "apaga el enchufe"
  { re: /^(prende|prender|enciende|encender|apaga|apagar) (el )?enchufe( (de la|del|de|en el|en la|en))?( (.+))?$/, run: async (m, env, changed) => {
    const t = await lightTarget(env, m[6] || "", "plug");
    if (t.err) return t.err;
    const on = !/^apag/.test(m[1]);
    changed.lights = { target: t.target, kind: "plug", on };
    return `${on ? "Prendiendo" : "Apagando"} ${t.label}.`;
  } },
  { re: /^(cuanto|que) (consume|gasta|consumen|gastan) (la casa|todo|los equipos|los enchufes)( ahora)?$|^cuanto (se )?(esta|estamos) (consumiendo|gastando)( ahora)?$/, run: async (m, env) => {
    const st = await env.NEXUS_KV.get("lights", "json");
    const list = ((st && st.bulbs) || []).filter((b) => !b.off);
    if (!list.length) return "Todavía no hay equipos Shelly conectados.";
    const w = Math.round(list.reduce((t, b) => t + (b.power || 0), 0));
    const top = list.filter((b) => b.power >= 1).sort((a, b) => b.power - a.power).slice(0, 3).map((b) => `${b.name || "sin nombre"} ${Math.round(b.power)} W`);
    return `Las luces y enchufes Shelly consumen ${w} watts ahora${top.length ? ": " + top.join(", ") : ""}.`;
  } },

  // ---------- luces Shelly (la tablet manda la orden a las ampolletas) ----------
  // "apaga la luz de la cocina", "prende todas las luces", "apaga las luces"
  { re: /^(prende|prender|enciende|encender|apaga|apagar) (todas )?(la |las |los )?(luz|luces|lampara|lamparas|ampolleta|ampolletas)( (de|del|en)( la| el| los| las)?)?( (.+))?$/, run: async (m, env, changed) => {
    const on = !/^apag/.test(m[1]);
    const t = await lightTarget(env, m[2] ? "" : m[9]);
    if (t.err) return t.err;
    changed.lights = { target: t.target, on, ...(t.kind ? { kind: t.kind } : {}) };
    return `${on ? "Prendiendo" : "Apagando"} ${t.label}.`;
  } },
  // "luz de la cocina al 30 %", "pon las luces al 50"
  { re: /^(pon |deja |baja |sube )?(la |las )?(luz|luces)( (de|del|en)( la| el)?)?( (.+?))? (al|a|en) (\d{1,3}) ?(%|por ciento)?$/, run: async (m, env, changed) => {
    const t = await lightTarget(env, m[8]);
    if (t.err) return t.err;
    const v = Math.max(1, Math.min(100, Number(m[10])));
    changed.lights = { target: t.target, brightness: v };
    return `${t.label[0].toUpperCase() + t.label.slice(1)} al ${v} %.`;
  } },
  // "sube la luz de la cocina", "baja las luces"
  { re: /^(sube|subele|baja|bajale) (un poco )?(la |las )?(luz|luces)( (de|del|en)( la| el)?)?( (.+))?$/, run: async (m, env, changed) => {
    const t = await lightTarget(env, m[9]);
    if (t.err) return t.err;
    const cur = t.bulbs.filter((b) => b.on);
    const now = cur.length ? Math.round(cur.reduce((a, b) => a + (b.brightness || 0), 0) / cur.length) : 0;
    const v = /^sub/.test(m[1]) ? Math.min(100, (now || 0) + 25) : Math.max(5, (now || 50) - 25);
    changed.lights = { target: t.target, brightness: v };
    return `${t.label[0].toUpperCase() + t.label.slice(1)} al ${v} %.`;
  } },
  // "luz cálida en la cocina", "pon las luces frías"
  { re: /^(pon |deja )?(la |las )?(luz|luces) (mas )?(calida|calidas|fria|frias|neutra|neutras|blanca|blancas|amarilla|amarillas)( (de|del|en)( la| el)?)?( (.+))?$/, run: async (m, env, changed) => {
    const t = await lightTarget(env, m[10]);
    if (t.err) return t.err;
    const tone = /^(calida|amarilla)/.test(m[5]) ? "calida" : /^(fria|blanca)/.test(m[5]) ? "fria" : "neutra";
    changed.lights = { target: t.target, tone };
    return `Luz ${{ calida: "cálida", fria: "fría", neutra: "neutra" }[tone]} ${t.target === "all" ? "en toda la casa" : "en " + t.target}.`;
  } },
  { re: /^(cuanto|que) (gastan|consumen|cuestan|gasto|consumo) (de )?(las )?(luces|ampolletas)( este mes| hoy)?$|^(cuanto|que) (gasto|consumo) (de luz )?(tienen|hacen) las (luces|ampolletas)$/, run: async (m, env) => {
    const e = await energySummary(env);
    if (!e) return "Todavía no tengo datos del consumo de las ampolletas. La tablet los manda cada media hora.";
    const f = (x) => String(Math.round(x * 100) / 100).replace(".", ",");
    const l = e.lights || e.month;
    return `Las ampolletas llevan ${f(l.kwh)} kilovatios hora este mes, unas ${f(l.kr)} coronas.` + (e.plugs ? ` Los enchufes, ${f(e.plugs.kwh)} kilovatios hora, unas ${f(e.plugs.kr)} coronas.` : ` Hoy, ${f(e.today.kr)} coronas.`);
  } },
  { re: /^(que|cuales) luces (hay )?(estan )?(prendidas|encendidas)$|^hay (alguna )?luz (prendida|encendida)$/, run: async (m, env) => {
    const st = await env.NEXUS_KV.get("lights", "json");
    const bulbs = ((st && st.bulbs) || []).filter((b) => b.kind !== "plug");
    if (!bulbs.length) return "Todavía no hay luces conectadas a NEXUS.";
    const on = bulbs.filter((b) => b.on && !b.off);
    if (!on.length) return "Todas las luces están apagadas.";
    const names = [...new Set(on.map((b) => b.name || "sin nombre"))];
    return `Hay ${on.length === 1 ? "una luz prendida" : on.length + " luces prendidas"}: ${names.join(", ")}.`;
  } },

  // ---------- tele (la tablet manda la orden a la TV Box) ----------
  { re: /^(enciende|prende|encender|prender) (la )?(tele|television|tv)$/, run: async (m, env, changed) => { changed.tv = { action: "on" }; return "Encendiendo la tele."; } },
  { re: /^(apaga|apagar) (la )?(tele|television|tv)$/, run: async (m, env, changed) => { changed.tv = { action: "off" }; return "Apagando la tele."; } },
  { re: /^(pausa|pausar|para|deten|reanuda|continua|sigue|play|dale play)( (la )?(tele|television|tv|video|pelicula|serie|youtube|netflix))?$/, run: async (m, env, changed) => { if (!m[2] && !/pausa|reanuda|play/.test(m[1])) return null; changed.tv = { action: "playpause" }; return /reanuda|continua|sigue|play/.test(m[1]) ? "Listo." : "Pausado."; } },
  { re: /^(sube|subele|subir|baja|bajale|bajar) (el )?(volumen|sonido)( de la (tele|television|tv))?( un poco| mucho| harto)?$/, run: async (m, env, changed) => { const up = /^sub/.test(m[1]); const n = /mucho|harto/.test(m[6] || "") ? 5 : 2; changed.tv = { action: up ? "volup" : "voldown", arg: n }; return up ? "Subiendo el volumen." : "Bajando el volumen."; } },
  { re: /^(silencia|silenciar|mutea|mutear|quita el sonido( de)?) (la )?(tele|television|tv)$|^silencio en la tele$/, run: async (m, env, changed) => { changed.tv = { action: "mute" }; return "Tele en silencio."; } },
  { re: /^(pon|abre|abrir|poner) (el |la )?(youtube music|youtube|netflix|disney( plus)?|disney\+)( en la (tele|television|tv))$|^(pon|abre) (el |la )?(netflix|disney( plus)?)$/, run: async (m, env, changed) => { const t = m[3] || m[9] || ""; const app = /music/.test(t) ? "music" : /youtube/.test(t) ? "youtube" : /netflix/.test(t) ? "netflix" : "disney"; changed.tv = { action: "app", arg: app }; return `Abriendo ${{ music: "YouTube Music", youtube: "YouTube", netflix: "Netflix", disney: "Disney+" }[app]} en la tele.`; } },
  { re: /^(busca|pon|buscar) (.+?) en youtube( en la tele)?$/, run: async (m, env, changed) => { const q = originalTail(ORIGINAL.text, m[2] + " en youtube" + (m[3] || "")).replace(/\s+en\s+youtube.*$/i, "").trim(); if (!q) return null; changed.tv = { action: "ytsearch", arg: q }; return `Buscando ${q} en YouTube.`; } },
  { re: /^(busca|pon|buscar|quiero ver|pon en la tele) (.+?)( en la (tele|television|tv))$|^busca en la (tele|television|tv) (.+)$/, run: async (m, env, changed) => { const raw = m[2] || m[6]; const q = originalTail(ORIGINAL.text, raw + (m[3] || "")).replace(/\s+en\s+la\s+(tele|televisi[oó]n|tv)$/i, "").trim(); if (!q) return null; changed.tv = { action: "search", arg: q }; return `Buscando ${q} en la tele.`; } },

  // ---------- quién está en casa y recados ----------
  {
    re: /^(quien|quienes) (esta|estan|hay) en (la )?casa$|^(hay alguien|esta alguien) en (la )?casa$/,
    run: async (m, env) => {
      const p = await S.getPresence(env);
      const names = Object.keys(p);
      if (!names.length) return "Todavía nadie avisa cuándo llega o sale. Se configura con un Atajo del iPhone o con el botón «Llegué» del celular.";
      const home = names.filter((n) => p[n].home);
      if (!home.length) return "Según los avisos, no hay nadie en casa.";
      return home.length === 1 ? `En casa está ${home[0]}.` : `En casa están ${home.slice(0, -1).join(", ")} y ${home.at(-1)}.`;
    },
  },
  {
    re: /^(ya )?(llego|esta en casa|volvio|ha llegado) (\w+)$|^(\w+) (ya )?(llego|esta en casa|volvio)$/,
    run: async (m, env) => {
      const name = S.familyName(m[3] || m[4]);
      if (!name) return null;
      const p = (await S.getPresence(env))[name];
      if (!p) return `No sé cuándo llega o sale ${name}: su celular todavía no avisa.`;
      const t = new Date(p.at).toLocaleTimeString("es-CL", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: TZ });
      return p.home ? `Sí, ${name} llegó a las ${t}.` : `Todavía no. ${name} salió a las ${t}.`;
    },
  },
  {
    re: /^cuando llegue (\w+) (dile|avisale|recuerdale|cuentale|comentale|digale) (que )?(.+)$/,
    run: async (m, env, changed) => {
      const r = await S.addErrand(env, { to: m[1], text: originalTail(ORIGINAL.text, m[4]) });
      changed.home = true;
      const name = S.familyName(m[1]);
      return r.now ? `${name} ya está en casa: le dejé la nota en el panel.` : `Listo, cuando llegue ${name} le dejo el recado en el panel.`;
    },
  },
  {
    re: /^cuanto (llevamos|hemos gastado|gastamos|va|vamos|llevo) (gastado )?(en el|de|del) (super|supermercado|comida)( este mes)?$/,
    run: async (m, env) => {
      const r = await S.receiptsSummary(env);
      const c = r.current;
      if (!c.count) return "Este mes todavía no hay boletas. Se agregan con una foto desde el celular, en Compras.";
      return `En ${c.label} llevan unas ${c.total} coronas en el súper, con ${c.count} ${c.count === 1 ? "boleta" : "boletas"}.` + (r.previous.count ? ` En ${r.previous.label} fueron ${r.previous.total}.` : "");
    },
  },

  // ---------- lista de compras ----------
  {
    re: /^(anade|agrega|apunta|pon|mete|anota|incluye|apuntame) (.+?) (a|en) (la|mi) (lista|compra)( de (la )?compras?| del super(mercado)?)?$/,
    run: async (m, env, changed) => {
      const items = m[2].split(/,| y /).map((s) => s.trim()).filter(Boolean).slice(0, 10);
      if (!items.length) return null;
      await H.addShopping(env, items);
      changed.home = true;
      return `Agregado a la lista: ${items.join(", ")}.`;
    },
  },
  {
    re: /^(que (hay|tenemos|tengo|falta|queda|pone) (en )?(la|mi) (lista|compra)( de (la )?compras?)?|lee(me)? (la|mi) lista( de (la )?compras?)?|que (hay|tenemos|tengo) que comprar|que (falta|necesitamos) comprar|(la )?lista de (la )?compras?|como (esta|va) la lista( de (la )?compras?)?)$/,
    run: async (m, env) => {
      const pending = (await H.listShopping(env)).filter((i) => !i.done).map((i) => i.text);
      if (!pending.length) return "La lista de compras está vacía.";
      return `En la lista hay ${pending.length === 1 ? "una cosa" : pending.length + " cosas"}: ${pending.slice(0, 12).join(", ")}.`;
    },
  },

  // ---------- recordatorio semanal o diario: "recuérdame cada lunes a las 8 sacar el cartón" ----------
  {
    re: /^(?:recuerdame|recuerdanos|avisame|avisanos)(?: que)? (?:todos los dias|cada dia|cada (lunes|martes|miercoles|jueves|viernes|sabado|domingo)|todos los (lunes|martes|miercoles|jueves|viernes|sabados|domingos)) a las (\d{1,2})(?:(?::| )(\d{2})| y (media|cuarto))?(?: (?:de la|por la) (manana|tarde|noche))? (?:que |de |para )?(.{2,120})$/,
    run: async (m, env, changed) => {
      const [, wd1, wd2, hh, mm, frac, part, text] = m;
      let h = Number(hh);
      const min = mm ? Number(mm) : frac === "media" ? 30 : frac === "cuarto" ? 15 : 0;
      if (h > 23 || min > 59) return null;
      if ((part === "tarde" || part === "noche") && h < 12) h += 12;
      const wd = wd1 || (wd2 || "").replace(/(sabado|domingo)s$/, "$1");
      const today = P.todayKey();
      const time = String(h).padStart(2, "0") + ":" + String(min).padStart(2, "0");
      let date = today;
      if (wd) {
        const target = ["domingo", "lunes", "martes", "miercoles", "jueves", "viernes", "sabado"].indexOf(wd);
        date = P.addDays(today, (target - new Date(today + "T12:00:00Z").getUTCDay() + 7) % 7);
      }
      let at = P.stockholmToMs(date, time);
      if (at < Date.now()) at = P.stockholmToMs(P.addDays(date, wd ? 7 : 1), time);
      const r = await P.addReminder(env, { text: originalTail(ORIGINAL.text, text), at, repeat: { unit: wd ? "week" : "day", every: 1 } });
      changed.home = true;
      return `Hecho: ${wd ? `cada ${wd}` : "cada día"} a las ${time} te recordaré ${r.text}. La primera vez, el ${P.whenText(r.at)}.`;
    },
  },

  // ---------- recordatorio con hora: "recuérdame mañana a las 6 de la tarde sacar la basura" ----------
  {
    re: /^(?:recuerdame|recuerdanos|avisame|avisanos)(?: que)? (?:(hoy|manana|pasado manana|el (lunes|martes|miercoles|jueves|viernes|sabado|domingo)) )?a las (\d{1,2})(?:(?::| )(\d{2})| y (media|cuarto))?(?: (?:de la|por la) (manana|tarde|noche))? (?:que |de |para )?(.{2,120})$/,
    run: async (m, env, changed) => {
      const [, when, wd, hh, mm, frac, part, text] = m;
      let h = Number(hh);
      const min = mm ? Number(mm) : frac === "media" ? 30 : frac === "cuarto" ? 15 : 0;
      if (h > 23 || min > 59) return null;
      if ((part === "tarde" || part === "noche") && h < 12) h += 12;
      const today = P.todayKey();
      let date = today;
      if (when === "manana") date = P.addDays(today, 1);
      else if (when === "pasado manana") date = P.addDays(today, 2);
      else if (wd) {
        const target = ["domingo", "lunes", "martes", "miercoles", "jueves", "viernes", "sabado"].indexOf(wd);
        const dow = new Date(today + "T12:00:00Z").getUTCDay();
        date = P.addDays(today, (target - dow + 7) % 7);
      }
      const time = String(h).padStart(2, "0") + ":" + String(min).padStart(2, "0");
      let at = P.stockholmToMs(date, time);
      if (at < Date.now()) {
        if (wd) at = P.stockholmToMs(P.addDays(date, 7), time);
        else if (!when && !part && h < 12 && P.stockholmToMs(date, String(h + 12).padStart(2, "0") + ":" + String(min).padStart(2, "0")) > Date.now()) at = P.stockholmToMs(date, String(h + 12).padStart(2, "0") + ":" + String(min).padStart(2, "0"));
        else if (!when) at = P.stockholmToMs(P.addDays(date, 1), time);
        else return null;
      }
      const r = await P.addReminder(env, { text: originalTail(ORIGINAL.text, text), at });
      changed.home = true;
      return `Listo, te lo recuerdo el ${P.whenText(r.at)}: ${r.text}.`;
    },
  },

  // ---------- menú ----------
  {
    re: /^(que (cenamos|comemos|hay de cena|hay para cenar|toca de cena)( hoy| esta noche| manana| esta semana| la semana)?|que hay (de|para) (cenar|cena)( hoy| manana| esta semana)?|que hay en el menu( de)?( hoy| manana| la semana| esta semana)?|(el )?menu( de)?( hoy| manana| la semana| esta semana)?)$/,
    run: async (m, env) => {
      const q = m[0];
      const menu = await L.getMenu(env, 7);
      if (/semana/.test(q)) {
        const set = menu.filter((d) => d.meal);
        if (!set.length) return "El menú de la semana está vacío. Pueden llenarlo en el panel, en Menú, o pedirme que lo planifique.";
        return "Menú: " + set.map((d) => `${d === menu[0] ? "hoy" : dayText(d.date).split(",")[0]}, ${d.meal}`).join("; ") + ".";
      }
      const d = /manana/.test(q) ? menu[1] : menu[0];
      const when = /manana/.test(q) ? "Mañana" : "Hoy";
      return d && d.meal ? `${when} toca ${d.meal}.` : `${when} no hay nada en el menú.`;
    },
  },

  // ---------- plantas ----------
  {
    re: /^(ya )?(he |hemos )?(regado|regue|regamos) (las |los )?(plantas|maceteros|flores)$|^(plantas regadas)$/,
    run: async (m, env, changed) => {
      const list = await L.listPlants(env);
      if (!list.length) return null;
      const out = await L.waterPlant(env, "");
      changed.home = true;
      return `¡Bien! Próximo riego: ${dayText(out[0].due)}.`;
    },
  },
  {
    re: /^(cuando (toca|hay que|tengo que|tenemos que) regar( las plantas)?|hay que regar( las plantas)?( hoy)?|toca regar( hoy)?|(las )?plantas)$/,
    run: async (m, env) => {
      const list = await L.listPlants(env);
      if (!list.length) return null;
      return list.map((p) => p.pending ? `Hay que regar ${L.plantPhrase(p.name)}${p.late ? `: lleva ${p.late} ${p.late === 1 ? "día" : "días"} de retraso` : " hoy"}.`
        : `El próximo riego de ${L.plantPhrase(p.name)} es el ${dayText(p.due)}.`).join(" ");
    },
  },

  // ---------- aurora, polen, aire ----------
  {
    re: /^((hay|habra|se vera|se veran|se ven|veremos) )?(auroras?|aurora boreal|auroras boreales)( esta noche| hoy)?$/,
    run: async (m, env) => {
      const a = await getAurora(env);
      if (!a || a.kp == null) return "No tengo la previsión de auroras ahora mismo.";
      if (a.chance === "alta") return `¡Buena noche para auroras! Actividad alta (Kp ${String(a.kp).replace(".", ",")}) hacia las ${a.when}${a.clouds != null ? `, con un ${a.clouds} % de nubes` : ""}. Mirad al norte, lejos de las luces.`;
      if (a.chance === "posible") return `Puede que se vean auroras bajas hacia el norte, sobre las ${a.when} (Kp ${String(a.kp).replace(".", ",")}).`;
      return `Esta noche es poco probable: actividad baja (Kp ${String(a.kp).replace(".", ",")})${a.clouds != null && a.clouds >= 70 ? " y además muy nublado" : ""}.`;
    },
  },
  {
    test: (q) => /\b(polen|alergia|alergias|calidad del aire|indice uv|rayos uv|uv)\b/.test(q) && words(q) <= 9,
    run: async (m, env) => {
      const a = await getAir(env);
      const parts = [];
      parts.push(a.pollen.length ? `Polen hoy: ${a.pollen.map((p) => `${p.name} ${p.level}`).join(", ")}.` : "Hoy apenas hay polen.");
      if (a.aqiText) parts.push(`La calidad del aire es ${a.aqiText}.`);
      if (a.uvMax >= 3) parts.push(`Índice UV máximo ${String(a.uvMax).replace(".", ",")}${a.uvMax >= 6 ? ": usen protector solar" : ""}.`);
      return parts.join(" ");
    },
  },

  // ---------- hora en otro país ----------
  {
    re: /^(que hora es|que horas son|la hora) en (.{3,30})$/,
    run: async (m, env) => {
      const place = m[2].replace(/^(el |la |los )/, "").trim();
      const abroad = await L.getAbroad(env);
      const mine = abroad.find((x) => x.name.toLowerCase().includes(place));
      const tz = mine ? mine.tz : ZONES[place];
      if (!tz) return null;
      const t = new Intl.DateTimeFormat("es-CL", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: tz }).format(new Date());
      return `En ${mine ? mine.name : place.charAt(0).toUpperCase() + place.slice(1)} son las ${t}.`;
    },
  },

  // ---------- festivos ----------
  {
    re: /^(cuando es el proximo festivo|(hay )?(algun )?festivo( esta semana| pronto)?|proximo festivo|cual es el proximo (festivo|dia festivo))$/,
    run: async () => {
      const t = P.todayKey(), y = Number(t.slice(0, 4));
      const next = [...L.holidaysOf(y), ...L.holidaysOf(y + 1)].filter((h) => h.red && h.date >= t).sort((a, b) => (a.date < b.date ? -1 : 1))[0];
      return next ? `El próximo festivo es ${next.name}, el ${dayText(next.date)}.` : null;
    },
  },

  // ---------- tareas de la casa ----------
  {
    re: /^(que tareas (hay|tenemos|tocan|quedan|me tocan|hay que hacer)( hoy| esta semana| pendientes)?|(las )?tareas( de (hoy|la casa|la semana))?|a quien le toca( hoy)?( .{2,40})?)$/,
    run: async (m, env) => {
      const list = await P.listChores(env);
      if (!list.length) return "No hay tareas de la casa anotadas. Puedes crearlas en el panel, en Tareas.";
      const due = list.filter((c) => c.dueIn <= 0);
      const say = (c) => `${c.name}${c.who ? `, le toca a ${c.who}` : ""}`;
      if (due.length) return `Hoy toca: ${due.slice(0, 5).map(say).join("; ")}.`;
      const next = list[0];
      return `Hoy no toca ninguna tarea. La próxima es ${say(next)}, ${next.dueIn === 1 ? "mañana" : `dentro de ${next.dueIn} días`}.`;
    },
  },

  // ---------- gasto de luz del mes ----------
  {
    test: (q) => /\b(luz|electricidad|consumo|kwh|kilovatios)\b/.test(q)
      && /\b(gastado|gastamos|gastando|llevamos|consumido|consumimos|vamos a pagar|pagaremos|pagamos|factura|este mes|al mes|del mes)\b/.test(q)
      && !/\b(enciende|apaga|lampara|luces)\b/.test(q) && words(q) <= 12,
    run: async (m, env) => powerMonthText(env),
  },

  // ---------- precio de la luz ----------
  {
    test: (q) => /\b(luz|electricidad|kwh|kilovatio)\b/.test(q) && /\b(cuesta|vale|precio|cara|barata|caro|barato|cuanto|cuando|esta|tarifa)\b/.test(q)
      && !/\b(enciende|apaga|prende|enciendes|apagas|lampara|salon|cocina|dormitorio|bano|habitacion|encendida|apagada|luces)\b/.test(q) && words(q) <= 10,
    run: async () => {
      const p = await getPower();
      const c = p.real.cheapestRest;
      const level = p.now.sek < p.avg * 0.9 ? "barata" : p.now.sek <= p.avg * 1.15 ? "en la media" : "cara";
      const best = c && c.h !== p.now.h ? ` La más barata del resto del día será a las ${c.h}:00, a ${kr(c.sek)}.` : " Ahora es lo más barato del día.";
      return `Ahora la luz cuesta ${kr(p.real.now)} coronas el kilovatio hora, con todo incluido: está ${level}.${best}`;
    },
  },

  // ---------- agenda de hoy ----------
  {
    re: /^(que (hay|tengo|tenemos|hacemos) (para )?hoy|que (hay|tengo|tenemos) (hoy )?en la agenda( hoy| para hoy)?|(la )?agenda (de|para) hoy|que planes (hay|tenemos) (para )?hoy|(tengo|tenemos|hay) algo (para )?hoy)$/,
    run: async (m, env) => {
      const a = await getAgenda(env);
      const nowHM = fHour.format(new Date());
      const left = (a.today || []).filter((e) => e.allDay || e.end >= nowHM);
      if (!left.length) return "Hoy no queda nada en la agenda.";
      return `Hoy: ${left.slice(0, 5).map((e) => (e.allDay ? e.title : `${e.title} a las ${e.start}`)).join(", ")}.`;
    },
  },

  // ---------- agenda de mañana ----------
  {
    re: /^(que (hay|tengo|tenemos|hacemos) (para )?manana|que (hay|tengo|tenemos) en la agenda (para )?manana|(la )?agenda (de|para) manana|que planes (hay|tenemos) (para )?manana|(tengo|tenemos|hay) algo (para )?manana)$/,
    run: async (m, env) => {
      const a = await getAgenda(env);
      const tmr = (a.upcoming || []).filter((e) => e.when === "Mañana");
      if (!tmr.length) return "Mañana no hay nada en la agenda.";
      return `Mañana: ${tmr.slice(0, 4).map((e) => e.title).join(", ")}.`;
    },
  },

  // ---------- alarma ----------
  {
    re: /^(a que hora (suena|sonara) (la|mi|el) (alarma|despertador)( manana)?|cuando suena (la|mi|el) (alarma|despertador)( manana)?|tengo (alguna )?alarma( puesta)?( para)?( manana)?|hay (alguna )?alarma( puesta)?( para)?( manana)?|a que hora me (despierto|levanto)( manana)?)$/,
    run: async (m, env) => nextAlarmText(env),
  },
  // Al final: "apaga la cocina 2", "prende el salón" (solo si es una habitación o luz que existe)
  { re: /^(prende|prender|enciende|encender|apaga|apagar) (la |el |los |las )?(.+)$/, run: async (m, env, changed) => {
    const st = await env.NEXUS_KV.get("lights", "json");
    const bulbs = (st && st.bulbs) || [];
    const f = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
    let hitB = bulbs.find((b) => f(b.room) === m[3] || f(b.name) === m[3]);
    // «prende el árbol» → enchufe «Enchufe chimenea y árbol»; «apaga el termo» → enchufe «Termo»
    if (!hitB && m[3].length >= 4) {
      const p = bulbs.filter((b) => b.kind === "plug" && b.name && f(b.name).split(" ").includes(m[3]));
      if (p.length === 1) {
        const on = !/^apag/.test(m[1]);
        changed.lights = { target: p[0].id, kind: "plug", on };
        return `${on ? "Prendiendo" : "Apagando"} ${/^(enchufe|luces|luz)/i.test(p[0].name) ? p[0].name.charAt(0).toLowerCase() + p[0].name.slice(1) : "el enchufe " + p[0].name}.`;
      }
    }
    if (!hitB) return null;
    const plug = hitB.kind === "plug" && !bulbs.some((b) => b.kind !== "plug" && (f(b.room) === m[3] || f(b.name) === m[3]));
    const t = await lightTarget(env, m[3], plug ? "plug" : undefined);
    if (t.err) return null;
    const on = !/^apag/.test(m[1]);
    changed.lights = { target: t.target, on, ...(plug ? { kind: "plug" } : {}) };
    return `${on ? "Prendiendo" : "Apagando"} ${t.label}.`;
  } },
];

function parseDuration(text) {
  const t = text.trim();
  if (/^media hora$/.test(t)) return 1800;
  if (/^(un )?cuarto de hora$/.test(t)) return 900;
  if (/^(una )?hora y media$/.test(t)) return 5400;
  let total = 0, matched = false;
  const re = /(\d+|[a-z_]+(?: y [a-z]+)?) (segundos?|minutos?|horas?)/g;
  let m;
  while ((m = re.exec(t))) {
    const n = num(m[1]);
    if (!n) return 0;
    total += n * (m[2].startsWith("seg") ? 1 : m[2].startsWith("min") ? 60 : 3600);
    matched = true;
  }
  if (/ y media$/.test(t) && matched) total += /horas?/.test(t) ? 1800 : 30;
  return matched && total >= 5 && total <= 86400 ? total : 0;
}

function sayDuration(s) {
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
  const parts = [];
  if (h) parts.push(h === 1 ? "una hora" : `${h} horas`);
  if (m) parts.push(m === 1 ? "un minuto" : `${m} minutos`);
  if (x) parts.push(`${x} segundos`);
  return parts.join(" y ");
}

// El final de la frase tal como se dijo (con tildes y mayúsculas), p. ej. el texto de un recordatorio
function originalTail(question, cleanedTail) {
  const n = cleanedTail.trim().split(/\s+/).length;
  const words = String(question).replace(/[¿?¡!.,;]+$/g, "").trim().split(/\s+/);
  const tail = words.slice(-n).join(" ").replace(/[¿?¡!.]+$/g, "");
  return tail.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[¿?¡!.,;:]/g, "") === cleanedTail.trim() ? tail : cleanedTail;
}

export async function quickAnswer(env, question, changed) {
  if (question.length > 90) return null;
  const q = clean(question);
  ORIGINAL.text = question;
  for (const it of INTENTS) {
    const m = it.re ? q.match(it.re) : it.test(q) ? [q] : null;
    if (!m) continue;
    try {
      const reply = await it.run(m, env, changed);
      if (reply) return reply;
    } catch { /* si falla un dato, que conteste la IA */ }
    return null;
  }
  return null;
}

export const _test = { clean, parseDuration, INTENTS };
