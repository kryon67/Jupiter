// Servidor MCP propio para Júpiter Studio / RuStudio (relay + OAuth 2.1 para Claude).
// Un solo archivo para Bun, sin dependencias ni base de datos.
//
//   App (celular) --WebSocket /__mcp_ws-->  este servidor  <--HTTPS /__mcp/<sesion>--  Claude
//
// La app confirma cada conexion nueva con su ventana "Approve". Los permisos de
// acceso van firmados con el token de la app, asi que siguen valiendo si el
// servidor se reinicia y dejan de valer si cambias el token en la app.
//
// Variables opcionales:
//   ALLOWED_SESSION          solo acepta esa sesion (los 16 caracteres del enlace)
//   ALLOWED_REDIRECT_HOSTS   hosts extra a los que puede volver el login, con comas
//   PUBLIC_ORIGIN            origen publico, si no se detecta solo
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

const env = process.env;
const MB = 1024 * 1024;
const MAX_BODY = 4 * MB;
const MAX_SESSIONS = 50;
const MAX_PENDING = 16;
const CALL_TIMEOUT = Number(env.CALL_TIMEOUT_MS) || 130_000; // la app espera 120 s una confirmacion
const RECONNECT_WAIT = Number(env.RECONNECT_WAIT_MS) || 8_000;
const AUTH_TTL = 5 * 60_000;
const ACCESS_TTL = 30 * 86_400;
const REFRESH_TTL = 180 * 86_400;
const REDIRECT_HOSTS = new Set(
  ["claude.ai", "claude.com", "localhost", "127.0.0.1", ...(env.ALLOWED_REDIRECT_HOSTS ?? "").split(",")]
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean),
);

type Sock = Bun.ServerWebSocket<{ sid?: string; timer?: Timer }>;
type Session = {
  ws: Sock;
  token: string;
  pending: Map<string, (r: Response) => void>;
  clients: Map<string, string>;
};
type Auth = {
  sid: string; pollKey: string; clientId: string; name: string; label: string;
  redirect: string; state: string; challenge: string; expires: number;
  sent: boolean; status: "waiting" | "approved" | "denied"; code?: string;
};
type Code = { sid: string; clientId: string; redirect: string; challenge: string; expires: number };

const sessions = new Map<string, Session>();
const auths = new Map<string, Auth>();
const codes = new Map<string, Code>();
const revoked = new Set<string>();

const rand = (n = 24) => randomBytes(n).toString("base64url");
const now = () => Math.floor(Date.now() / 1000);
const hash = (s: string) => createHash("sha256").update(s).digest("base64url");
const same = (a: string, b: string) => timingSafeEqual(Buffer.from(hash(a)), Buffer.from(hash(b)));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const NO_STORE = { "Cache-Control": "no-store" };
const json = (v: unknown, status = 200, headers: Record<string, string> = {}) =>
  Response.json(v, { status, headers: { ...NO_STORE, ...headers } });
const oauthError = (error: string, description: string, status = 400) =>
  json({ error, error_description: description }, status);

function originOf(req: Request): string {
  if (env.PUBLIC_ORIGIN) return env.PUBLIC_ORIGIN.replace(/\/+$/, "");
  if (env.RAILWAY_PUBLIC_DOMAIN) return "https://" + env.RAILWAY_PUBLIC_DOMAIN;
  const url = new URL(req.url);
  const proto = req.headers.get("x-forwarded-proto")?.split(",")[0].trim() || url.protocol.slice(0, -1);
  return `${proto}://${url.host}`;
}

// ---- permisos firmados: <tipo>.<sesion>.<cliente>.<vence>.<firma>

function sign(kind: "a" | "r", sid: string, client: string, ttl: number, key: string): string {
  const head = `${kind}.${sid}.${client}.${now() + ttl}`;
  return `${head}.${createHmac("sha256", key).update(head).digest("base64url")}`;
}

function verify(kind: "a" | "r", value: string, sid: string, key: string): string | null {
  const parts = value.split(".");
  if (parts.length !== 5 || parts[0] !== kind || parts[1] !== sid) return null;
  if (!(Number(parts[3]) > now())) return null;
  const head = parts.slice(0, 4).join(".");
  if (!same(parts[4], createHmac("sha256", key).update(head).digest("base64url"))) return null;
  return revoked.has(`${sid}.${parts[2]}`) ? null : parts[2];
}

// ---- clientes OAuth: el client_id lleva sus propios datos, no hay que guardarlos

function redirectAllowed(uri: string): boolean {
  try {
    const u = new URL(uri);
    if (u.username || u.password || u.hash || !REDIRECT_HOSTS.has(u.hostname)) return false;
    const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
    return u.protocol === "https:" || (local && u.protocol === "http:");
  } catch {
    return false;
  }
}

function readClient(id: string): { n: string; r: string[] } | null {
  try {
    const c = JSON.parse(Buffer.from(id, "base64url").toString());
    return typeof c.n === "string" && Array.isArray(c.r) && c.r.every(redirectAllowed) ? c : null;
  } catch {
    return null;
  }
}

// ---- lado de la app

const send = (ws: Sock, v: unknown) => ws.send(JSON.stringify(v));

function sendClients(s: Session) {
  const list = [...s.clients].map(([client_id, name]) => ({ client_id, name }));
  send(s.ws, { type: "clients", clients: list.map(({ name }) => ({ name })), oauth_clients: list });
}

function flushAuth(sid: string) {
  const s = sessions.get(sid);
  if (!s) return;
  for (const [id, a] of auths) {
    if (a.sid !== sid || a.sent || a.status !== "waiting") continue;
    a.sent = true;
    send(s.ws, { type: "auth_request", auth_id: id, client_name: a.label, client_id: hash(a.clientId).slice(0, 12) });
  }
}

function drop(ws: Sock) {
  clearTimeout(ws.data.timer);
  const sid = ws.data.sid;
  const s = sid && sessions.get(sid);
  if (!sid || !s || s.ws !== ws) return;
  sessions.delete(sid);
  for (const finish of [...s.pending.values()]) finish(offline());
}

function onFrame(ws: Sock, raw: string) {
  const msg = JSON.parse(raw);
  if (msg.type === "register") {
    const { session: sid, token } = msg;
    const refuse = (message: string) => {
      send(ws, { type: "error", message });
      ws.close(1008, "Rejected");
    };
    if (!/^[0-9a-f]{12,64}$/.test(sid) || typeof token !== "string" || token.length < 16) return refuse("Invalid session");
    if (env.ALLOWED_SESSION && env.ALLOWED_SESSION !== sid) return refuse("This relay is private");
    const old = sessions.get(sid);
    if (old && !same(old.token, token)) return refuse("Session already in use");
    if (!old && sessions.size >= MAX_SESSIONS) return refuse("Relay is full");
    if (old && old.ws !== ws) {
      drop(old.ws);
      old.ws.close(1000, "Replaced");
    }
    clearTimeout(ws.data.timer);
    ws.data.sid = sid;
    const s: Session = { ws, token, pending: new Map(), clients: old?.clients ?? new Map() };
    sessions.set(sid, s);
    send(ws, { type: "registered", session: sid, mcp_url: `${(ws.data as any).origin}/__mcp/${sid}` });
    sendClients(s);
    flushAuth(sid);
    return;
  }
  const sid = ws.data.sid;
  const s = sid && sessions.get(sid);
  if (!sid || !s || s.ws !== ws) return;
  switch (msg.type) {
    case "ping":
      return send(ws, { type: "pong" });
    case "settings":
      if (typeof msg.token === "string" && msg.token.length >= 16) s.token = msg.token;
      return;
    case "response":
      s.pending.get(msg.id)?.(msg.response == null ? new Response(null, { status: 202 }) : json(msg.response));
      return;
    case "auth_decision": {
      const a = auths.get(msg.auth_id);
      if (!a || a.sid !== sid || a.status !== "waiting" || a.expires < Date.now()) return;
      a.status = msg.approved === true ? "approved" : "denied";
      if (a.status === "approved") {
        a.code = rand();
        codes.set(a.code, { sid, clientId: a.clientId, redirect: a.redirect, challenge: a.challenge, expires: Date.now() + 120_000 });
      }
      return;
    }
    case "revoke_client":
    case "revoke_all":
      for (const id of msg.type === "revoke_all" ? [...s.clients.keys()] : [String(msg.client_id)]) {
        revoked.add(`${sid}.${id}`);
        s.clients.delete(id);
      }
      return sendClients(s);
  }
}

// ---- lado de Claude

const offline = () =>
  json({ error: "studio_offline", message: "Júpiter Studio no esta conectado. Abre la app y revisa que MCP diga Connected." }, 503, { "Retry-After": "5" });

/** La app se reconecta sola al cambiar de red o volver de segundo plano: se le da un momento. */
async function waitSession(sid: string): Promise<Session | undefined> {
  const until = Date.now() + RECONNECT_WAIT;
  while (!sessions.has(sid) && Date.now() < until) await sleep(250);
  return sessions.get(sid);
}

async function mcp(req: Request, sid: string, origin: string): Promise<Response> {
  const unauthorized = (extra = "") =>
    json({ error: "unauthorized" }, 401, {
      "WWW-Authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/__mcp/${sid}"${extra}`,
    });
  const bearer = /^Bearer (.+)$/i.exec(req.headers.get("authorization") ?? "")?.[1]?.trim();
  if (!bearer) return unauthorized();
  if (Number(req.headers.get("content-length")) > MAX_BODY) return new Response(null, { status: 413 });
  const body = req.method === "POST" ? await req.text() : "";

  let s = await waitSession(sid);
  if (!s) return offline();
  const client = same(bearer, s.token) ? "token" : verify("a", bearer, sid, s.token);
  if (!client) return unauthorized(', error="invalid_token"');
  if (req.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
  if (body.length > MAX_BODY) return new Response(null, { status: 413 });

  let message: any;
  try {
    message = JSON.parse(body);
  } catch {
    return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
  }
  if (message?.jsonrpc !== "2.0") return json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid request" } }, 400);
  if (typeof message.method !== "string") return new Response(null, { status: 202 });
  if (s.pending.size >= MAX_PENDING) return new Response(null, { status: 429 });
  if (!s.clients.has(client)) {
    s.clients.set(client, client === "token" ? "Bearer token" : "Claude");
    sendClients(s);
  }

  const id = rand(12);
  return new Promise<Response>((resolve) => {
    const finish = (r: Response) => {
      clearTimeout(timer);
      s.pending.delete(id);
      resolve(r);
    };
    const timer = setTimeout(() => finish(json({ error: "timeout", message: "Júpiter Studio no respondio a tiempo." }, 504)), CALL_TIMEOUT);
    s.pending.set(id, finish);
    send(s.ws, { type: "request", client: s.clients.get(client), id, message });
  });
}

function metadata(origin: string, sid: string) {
  const issuer = `${origin}/s/${sid}`;
  return json({
    issuer,
    authorization_endpoint: `${issuer}/authorize`,
    token_endpoint: `${issuer}/token`,
    registration_endpoint: `${issuer}/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    authorization_response_iss_parameter_supported: true,
    scopes_supported: ["studio"],
  });
}

async function register(req: Request): Promise<Response> {
  const body: any = await req.json().catch(() => null);
  const uris = body?.redirect_uris;
  if (!Array.isArray(uris) || !uris.length || uris.length > 5 || !uris.every((u: unknown) => typeof u === "string" && u.length < 300 && redirectAllowed(u)))
    return oauthError("invalid_redirect_uri", "Redirect host not allowed by this relay");
  const name = (typeof body.client_name === "string" ? body.client_name : "Cliente MCP").replace(/[^\p{L}\p{N} ._()-]/gu, "").slice(0, 40);
  return json(
    {
      client_id: Buffer.from(JSON.stringify({ n: name, r: uris })).toString("base64url"),
      client_id_issued_at: now(),
      client_name: name,
      redirect_uris: uris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    },
    201,
  );
}

function page(inner: string, status = 200, script = ""): Response {
  const nonce = rand(12);
  return new Response(
    `<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Conectar Júpiter Studio</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#17181c;color:#eee;font:17px/1.5 system-ui,sans-serif}main{max-width:22rem;padding:1.5rem}h1{font-size:1.4rem;margin:0 0 .75rem}b.code{display:block;font-size:2.6rem;letter-spacing:.3rem;margin:.75rem 0;color:#ffcf4a}p{color:#bcbec6}a{color:#ffcf4a}</style>
<main>${inner}</main>${script ? `<script nonce="${nonce}">${script}</script>` : ""}</html>`,
    {
      status,
      headers: {
        ...NO_STORE,
        "Content-Type": "text/html; charset=utf-8",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy": `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'`,
      },
    },
  );
}

function authorize(q: URLSearchParams, sid: string): Response {
  const clientId = q.get("client_id") ?? "";
  const client = readClient(clientId);
  const redirect = q.get("redirect_uri") ?? "";
  if (!client || !client.r.includes(redirect)) return page("<h1>Enlace no v&aacute;lido</h1><p>Vuelve a Claude y conecta de nuevo.</p>", 400);
  const challenge = q.get("code_challenge") ?? "";
  if (q.get("response_type") !== "code" || q.get("code_challenge_method") !== "S256" || !/^[\w-]{43}$/.test(challenge))
    return page("<h1>Solicitud incompleta</h1><p>El cliente debe usar PKCE S256.</p>", 400);
  if ([...auths.values()].filter((a) => a.sid === sid && a.status === "waiting").length >= 5 || auths.size > 500)
    return page("<h1>Demasiados intentos</h1><p>Espera cinco minutos y vuelve a probar.</p>", 429);

  const number = String(randomInt(1000, 10000));
  const id = rand(12);
  const a: Auth = {
    sid, pollKey: rand(), clientId, name: client.n, label: `${client.n} (codigo ${number})`,
    redirect, state: q.get("state") ?? "", challenge, expires: Date.now() + AUTH_TTL, sent: false, status: "waiting",
  };
  auths.set(id, a);
  flushAuth(sid);
  return page(
    `<h1>Aprueba en Júpiter Studio</h1><p>Abre la app. Ver&aacute;s una ventana con este c&oacute;digo:</p><b class="code">${number}</b><p>Si coincide, toca <strong>Approve</strong> y vuelve aqu&iacute;. Tienes 2 minutos.</p><p id="s">Esperando&hellip;</p><p><a href="">Enviar otra vez</a></p>`,
    200,
    `const s=document.getElementById("s");async function t(){try{const r=await fetch("poll",{method:"POST",body:${JSON.stringify(JSON.stringify({ id, key: a.pollKey }))}});const j=await r.json();if(j.go){location.replace(j.go);return}s.textContent=j.text;if(j.end)return}catch{}setTimeout(t,1500)}t();`,
  );
}

async function poll(req: Request, sid: string, origin: string): Promise<Response> {
  const body: any = await req.json().catch(() => null);
  const a = auths.get(body?.id);
  if (!a || a.sid !== sid || !same(String(body.key), a.pollKey) || a.expires < Date.now())
    return json({ end: true, text: "La solicitud caduc\u00f3. Toca Enviar otra vez." });
  if (a.status === "waiting")
    return json({ text: sessions.has(sid) ? "Esperando tu aprobaci\u00f3n\u2026" : "La app no est\u00e1 conectada. Abre Júpiter Studio y activa MCP." });
  const go = new URL(a.redirect);
  if (a.status === "approved") go.searchParams.set("code", a.code!);
  else go.searchParams.set("error", "access_denied");
  if (a.state) go.searchParams.set("state", a.state);
  go.searchParams.set("iss", `${origin}/s/${sid}`);
  return json({ go: go.href });
}

async function token(req: Request, sid: string): Promise<Response> {
  const f = new URLSearchParams(await req.text());
  const s = await waitSession(sid);
  if (!s) return oauthError("temporarily_unavailable", "Júpiter Studio is offline", 503);
  let client: string;
  if (f.get("grant_type") === "authorization_code") {
    const value = f.get("code") ?? "";
    const c = codes.get(value);
    codes.delete(value);
    const ok = c && c.sid === sid && c.expires > Date.now() && c.clientId === f.get("client_id") &&
      c.redirect === f.get("redirect_uri") && same(hash(f.get("code_verifier") ?? ""), c.challenge);
    if (!ok) return oauthError("invalid_grant", "Invalid or expired code");
    client = hash(c.clientId).slice(0, 12);
    revoked.delete(`${sid}.${client}`);
  } else if (f.get("grant_type") === "refresh_token") {
    const found = verify("r", f.get("refresh_token") ?? "", sid, s.token);
    if (!found) return oauthError("invalid_grant", "Invalid refresh token");
    client = found;
  } else return oauthError("unsupported_grant_type", "Use authorization_code or refresh_token");
  return json({
    access_token: sign("a", sid, client, ACCESS_TTL, s.token),
    token_type: "Bearer",
    expires_in: ACCESS_TTL,
    refresh_token: sign("r", sid, client, REFRESH_TTL, s.token),
    scope: "studio",
  });
}

setInterval(() => {
  const t = Date.now();
  for (const [k, a] of auths) if (a.expires < t) auths.delete(k);
  for (const [k, c] of codes) if (c.expires < t) codes.delete(k);
}, 30_000);

const server = Bun.serve<any, any>({
  port: Number(env.PORT) || 3000,
  hostname: "0.0.0.0",
  idleTimeout: 0,
  maxRequestBodySize: MAX_BODY + 1024,
  async fetch(req, srv) {
    const path = new URL(req.url).pathname;
    const origin = originOf(req);
    if (path === "/") return page("<h1>Servidor MCP activo</h1><p>Pon esta direcci&oacute;n en Júpiter Studio, en <strong>MCP Server &rarr; Cloud MCP relay</strong>.</p>");
    if (path === "/health") return json({ ok: true });
    if (path === "/__mcp_ws") {
      if (req.headers.has("origin")) return new Response(null, { status: 403 });
      return srv.upgrade(req, { data: { origin } }) ? undefined : new Response(null, { status: 426 });
    }
    let m = /^\/__mcp\/([0-9a-f]{12,64})(?:\/mcp)?$/.exec(path);
    if (m) return mcp(req, m[1], origin);
    m = /^\/\.well-known\/oauth-protected-resource\/__mcp\/([0-9a-f]{12,64})(\/mcp)?$/.exec(path);
    if (m)
      return json({
        resource: `${origin}/__mcp/${m[1]}${m[2] ?? ""}`,
        authorization_servers: [`${origin}/s/${m[1]}`],
        bearer_methods_supported: ["header"],
        scopes_supported: ["studio"],
        resource_name: "Júpiter Studio",
      });
    m = /^\/\.well-known\/(?:oauth-authorization-server|openid-configuration)\/s\/([0-9a-f]{12,64})$/.exec(path) ??
      /^\/s\/([0-9a-f]{12,64})\/\.well-known\/openid-configuration$/.exec(path);
    if (m) return metadata(origin, m[1]);
    m = /^\/s\/([0-9a-f]{12,64})\/(authorize|poll|token|register)$/.exec(path);
    if (m) {
      const [, sid, action] = m;
      if (action === "authorize" && req.method === "GET") return authorize(new URL(req.url).searchParams, sid);
      if (req.method !== "POST") return new Response(null, { status: 405 });
      if (action === "poll") return poll(req, sid, origin);
      if (action === "token") return token(req, sid);
      if (action === "register") return register(req);
    }
    return new Response(null, { status: 404 });
  },
  websocket: {
    maxPayloadLength: 32 * MB,
    idleTimeout: 120,
    open(ws: Sock) {
      ws.data.timer = setTimeout(() => ws.close(1008, "Register first"), 8000);
    },
    message(ws: Sock, data) {
      try {
        onFrame(ws, String(data));
      } catch {
        ws.close(1008, "Invalid message");
      }
    },
    close: drop,
  },
});
console.log(`Servidor MCP escuchando en el puerto ${server.port}`);
