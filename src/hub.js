// Conexión en vivo con las pantallas (tablet y celulares) mediante WebSocket.
// Cuando alguien agrega algo a la lista o deja una nota, el servidor lo envía al momento
// a todas las pantallas conectadas, sin esperar a la siguiente actualización.
// Usa un Durable Object con "hibernación": mientras nadie escribe, no consume nada.

import { DurableObject } from "cloudflare:workers";

export class HomeHub extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    // Los "ping" de las pantallas se contestan solos, sin despertar al objeto
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  async fetch(request) {
    if (request.headers.get("Upgrade") !== "websocket") return new Response("Se esperaba WebSocket", { status: 426 });
    const asked = new URL(request.url).searchParams.get("scope");
    const scope = ["full", "family", "guest"].includes(asked) ? asked : "guest";
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server, [scope]);
    return new Response(null, { status: 101, webSocket: client, headers: { "Sec-WebSocket-Protocol": "nexus" } });
  }

  // Envía un mensaje a las pantallas. scope: "full" (tablet), "family", "guest", una lista
  // de ellos, o nada para todas.
  async broadcast(msg, scope) {
    const text = JSON.stringify(msg);
    const scopes = scope ? (Array.isArray(scope) ? scope : [scope]) : null;
    const sockets = scopes ? scopes.flatMap((sc) => this.ctx.getWebSockets(sc)) : this.ctx.getWebSockets();
    for (const ws of sockets) {
      try { ws.send(text); } catch { /* conexión ya cerrada */ }
    }
  }

  // Órdenes de luces: la tablet confirma las que cumplió; la nube solo actúa si no hubo
  // confirmación y si no llegó una orden más nueva para lo mismo (así no se repite una vieja)
  async lightsClaim(key, id) { await this.ctx.storage.put("lk:" + key, id); }
  async lightsAck(id) { await this.ctx.storage.put("la:" + id, Date.now()); }
  async lightsShouldCloud(key, id) {
    const [last, ack] = await Promise.all([this.ctx.storage.get("lk:" + key), this.ctx.storage.get("la:" + id)]);
    if (ack) { await this.ctx.storage.delete("la:" + id); return false; }
    return last === id;
  }

  async webSocketMessage() { /* las pantallas solo escuchan */ }
  async webSocketClose(ws, code) { try { ws.close(code, "adiós"); } catch { /* ya cerrada */ } }
  async webSocketError(ws) { try { ws.close(1011, "error"); } catch { /* ya cerrada */ } }
}

// Aviso a las pantallas (no bloquea la respuesta)
export function notify(env, ctx, msg, scope) {
  if (!env.HUB) return Promise.resolve();
  const p = env.HUB.get(env.HUB.idFromName("casa")).broadcast(msg, scope).catch((e) => console.error("hub", e));
  if (ctx) ctx.waitUntil(p);
  return p;
}

export const hubOf = (env) => env.HUB ? env.HUB.get(env.HUB.idFromName("casa")) : null;
