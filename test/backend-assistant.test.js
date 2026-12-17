// Backend 1.42.0 bloque B: asistente por intención (contexto/herramientas,
// cap de vueltas, modelo menor solo seguro). IA y KV simuladas.
const { test } = require("node:test");
const assert = require("node:assert/strict");

test("plan: clima simple va al modelo menor con solo su herramienta y contexto", async () => {
  const { planAssistant } = await import("../src/intent.js");
  const p = planAssistant("¿Necesito abrigo el jueves si salgo temprano por la mañana?");
  assert.deepEqual(p.intents, ["clima"]);
  assert.deepEqual(p.tools, ["consultar_clima"]);
  assert.deepEqual(p.context, ["clima", "warnings"]);
  assert.equal(p.smallModel, true);
  assert.equal(p.maxSteps, 2);
});

test("plan: conversación general sin herramientas ni contexto de la casa", async () => {
  const { planAssistant } = await import("../src/intent.js");
  const p = planAssistant("Cuéntame un chiste corto");
  assert.deepEqual(p.tools, []);
  assert.deepEqual(p.context, []);
  assert.equal(p.smallModel, true);
});

test("plan: lo que cambia la casa nunca va al modelo menor", async () => {
  const { planAssistant } = await import("../src/intent.js");
  for (const q of [
    "Borra la alarma de las siete",
    "Crea un evento mañana a las diez para Ana",
    "Prende las luces de la cocina y baja el brillo",
    "Pon el menú de la semana y pasa los ingredientes a la lista de compras",
    "Activa el modo vacaciones desde mañana",
  ]) {
    const p = planAssistant(q);
    assert.equal(p.smallModel, false, q);
    assert.ok(p.tools === null || p.tools.length > 0, q);
    assert.ok(p.maxSteps <= 4, "cap de vueltas bajo el antiguo 6: " + q);
  }
});

test("plan: varias intenciones unen herramientas; ambiguo conserva todo", async () => {
  const { planAssistant } = await import("../src/intent.js");
  const multi = planAssistant("Apaga las luces del salón y agrega leche a la lista de compras");
  assert.ok(multi.intents.includes("luces") && multi.intents.includes("compra"));
  assert.ok(multi.tools.includes("luces") && multi.tools.includes("anadir_compra"));
  assert.ok(!multi.tools.includes("crear_evento"), "sin herramientas de agenda");
  assert.equal(multi.maxSteps, 4);

  const amb = planAssistant("Haz eso de antes, por favor", { history: [{ role: "user", text: "algo" }] });
  assert.equal(amb.ambiguous, true);
  assert.equal(amb.tools, null, "ambiguo: todas las herramientas, como antes");
  assert.equal(amb.context, null, "ambiguo: contexto completo, como antes");
  assert.equal(amb.smallModel, false);

  const energia = planAssistant("¿A qué hora está barata la luz para la lavadora?");
  assert.ok(energia.intents.includes("energia"));
  assert.ok(!energia.tools.includes("luces"), "precio de la luz no es prender luces");
});

function fakeEnv(aiRun) {
  return {
    NEXUS_KV: { async get() { return null; }, async put() {}, async delete() {} },
    AI: { run: aiRun },
  };
}

test("asistente: chiste usa modelo menor, sin herramientas y sin contexto de la casa", async () => {
  const { askAssistant } = await import("../src/assistant.js");
  const seen = [];
  const env = fakeEnv(async (model, opts) => {
    seen.push({ model, opts });
    return { choices: [{ message: { content: "¿Por qué el libro de matemáticas estaba triste? Porque tenía muchos problemas." } }], usage: { prompt_tokens: 100, completion_tokens: 20 } };
  });
  const r = await askAssistant(env, { text: "Cuéntame un chiste corto" });
  assert.match(r.reply, /problemas/);
  assert.equal(seen.length, 1);
  assert.match(seen[0].model, /gpt-oss-20b/, "modelo menor para conversación general");
  assert.deepEqual(seen[0].opts.tools, []);
  const system = seen[0].opts.messages[0].content;
  assert.ok(!system.includes("Menú de la semana"), "la guía de menú no viaja en un chiste");
  assert.ok(!system.includes("crear_temporizador"), "ni la de temporizadores");
  assert.ok(seen[0].opts.messages.at(-1).content.includes("Datos actuales"), "formato del mensaje conservado");
  assert.ok(seen[0].opts.messages.at(-1).content.includes("{}"), "sin datos de la casa en el contexto");
});

test("asistente: si el modelo menor falla, reintenta una vez con el grande", async () => {
  const { askAssistant } = await import("../src/assistant.js");
  const models = [];
  const env = fakeEnv(async (model) => {
    models.push(model);
    if (/gpt-oss-20b/.test(model)) throw new Error("modelo menor caído");
    return { choices: [{ message: { content: "Claro, ahí va." } }], usage: {} };
  });
  const r = await askAssistant(env, { text: "Cuéntame un chiste corto" });
  assert.equal(r.reply, "Claro, ahí va.");
  assert.equal(models.length, 2);
  assert.match(models[0], /gpt-oss-20b/);
  assert.match(models[1], /120b/);
  assert.match(r.model, /120b/);
});

test("asistente: cap de vueltas por intención (agenda: 3, no 6)", async () => {
  const { askAssistant } = await import("../src/assistant.js");
  let calls = 0;
  const env = fakeEnv(async (model, opts) => {
    calls++;
    assert.match(model, /120b/, "crear eventos va al modelo grande");
    assert.ok(opts.tools.every((t) => ["consultar_agenda", "crear_evento", "modificar_evento", "borrar_evento"].includes(t.function.name)),
      "solo herramientas de agenda");
    return {
      choices: [{ message: { content: "", tool_calls: [{ id: "c" + calls, function: { name: "crear_evento", arguments: JSON.stringify({ persona: "ana", titulo: "Dentista", fecha: "2026-12-20", inicio: "10:00" }) } }] } }],
      usage: {},
    };
  });
  const r = await askAssistant(env, { text: "Crea un evento el sábado a las diez para Ana que se llama dentista y déjalo agendado" });
  assert.equal(calls, 3, "se corta en el cap de la intención");
  assert.match(r.reply, /enredé/);
});
