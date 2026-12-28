const SERVER_VERSION = "lite-public.3";
const LIMITS = Object.freeze({ key: 200, value: 100_000, query: 500, results: 20 });
const MIN_TOKEN_LENGTH = 43;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]+$/;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/") return landingPage();

    const bearerEndpoint = url.pathname === "/mcp";
    const secretUrlEndpoint = isAuthorizedUrlPath(url.pathname, env.MEMORY_TOKEN);
    if (!bearerEndpoint && !secretUrlEndpoint) return new Response("Not Found", { status: 404 });
    if (request.method === "OPTIONS") return corsResponse(env);
    if (bearerEndpoint && !isAuthorized(request, env.MEMORY_TOKEN)) {
      return new Response("Unauthorized", { status: 401 });
    }
    if (request.method === "GET") return sseInit(env);
    if (request.method !== "POST") return new Response("Method Not Allowed", { status: 405 });

    let body;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON" }, 400, env);
    }

    const { method, params, id } = body;
    try {
      if (method === "initialize") {
        return jsonResponse(rpcResult(id, {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "personal-ai-memory-lite", version: SERVER_VERSION },
        }), 200, env);
      }
      if (method === "tools/list") return jsonResponse(rpcResult(id, { tools: TOOLS }), 200, env);
      if (method === "tools/call") {
        const result = await callTool(params?.name, params?.arguments || {}, env);
        const content = [{type:"text",text:typeof result === "string" ? result : JSON.stringify(result, null, 2)}];
        if (ctx && ["get_memory","find_memory_keys"].includes(params.name)) {
          const notice = await updateNotice(env, "lite", SERVER_VERSION);
          if (notice) content.push(notice);
        }
        return jsonResponse(rpcResult(id, {content}), 200, env);
      }
      return jsonResponse(rpcError(id, -32601, "Method not found"), 200, env);
    } catch (error) {
      return jsonResponse(rpcError(id, -32603, safeError(error)), 200, env);
    }
  },
};

const TOOLS = [
  {
    name: "save_memory",
    description: "Save or replace one memory in KV.",
    inputSchema: {
      type: "object",
      properties: {
        key: { type: "string", maxLength: LIMITS.key },
        value: { type: "string", maxLength: LIMITS.value },
      },
      required: ["key", "value"],
    },
  },
  {
    name: "get_memory",
    description: "Read one memory by its complete key.",
    inputSchema: {
      type: "object",
      properties: { key: { type: "string", maxLength: LIMITS.key } },
      required: ["key"],
    },
  },
  {
    name: "find_memory_keys",
    description: "Find a bounded number of keys using a query or prefix.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", maxLength: LIMITS.query },
        prefix: { type: "string", maxLength: LIMITS.key },
        limit: { type: "integer", minimum: 1, maximum: LIMITS.results },
      },
    },
  },
  {
    name: "delete_memory",
    description: "Delete one memory only when confirmKey exactly matches key.",
    inputSchema: {
      type: "object",
      properties: {
        key: { type: "string", maxLength: LIMITS.key },
        confirmKey: { type: "string", maxLength: LIMITS.key },
      },
      required: ["key", "confirmKey"],
    },
  },
];

async function callTool(name, args, env) {
  if (name === "save_memory") {
    validateKey(args.key);
    validateValue(args.value);
    await env.MEMORY.put(args.key, args.value);
    return { key: args.key, saved: true };
  }
  if (name === "get_memory") {
    validateKey(args.key);
    const value = await env.MEMORY.get(args.key);
    return value === null ? `Not found: ${args.key}` : value;
  }
  if (name === "find_memory_keys") return findMemoryKeys(args, env);
  if (name === "delete_memory") {
    validateKey(args.key);
    if (args.confirmKey !== args.key) throw new Error("confirmKey must exactly match key");
    await env.MEMORY.delete(args.key);
    return { key: args.key, deleted: true };
  }
  throw new Error(`Unknown tool: ${name}`);
}

async function findMemoryKeys(args, env) {
  const query = typeof args.query === "string" ? args.query.trim() : "";
  const prefix = typeof args.prefix === "string" ? args.prefix.trim() : "";
  if (!query && !prefix) throw new Error("query or prefix is required; unfiltered listing is disabled");
  if (query.length > LIMITS.query) throw new Error(`query must not exceed ${LIMITS.query} characters`);
  if (prefix.length > LIMITS.key) throw new Error(`prefix must not exceed ${LIMITS.key} characters`);
  const limit = clampInt(args.limit, 10, 1, LIMITS.results);
  const needle = query.toLocaleLowerCase("zh-CN");
  const results = [];
  let cursor;
  do {
    const page = await env.MEMORY.list({ cursor, prefix: prefix || undefined, limit: 1_000 });
    for (const item of page.keys) {
      if (isNoticeKey(item.name)) continue;
      if (!needle || item.name.toLocaleLowerCase("zh-CN").includes(needle)) results.push(item.name);
      if (results.length >= limit) break;
    }
    cursor = page.list_complete || results.length >= limit ? undefined : page.cursor;
  } while (cursor);
  return { count: results.length, results };
}

function validateKey(key) {
  if (typeof key !== "string" || !key.trim()) throw new Error("key is required");
  if (key.length > LIMITS.key) throw new Error(`key must not exceed ${LIMITS.key} characters`);
  if (/[\u0000-\u001f\u007f]/u.test(key)) throw new Error("key must not contain control characters");
}

function validateValue(value) {
  if (typeof value !== "string") throw new Error("value must be a string");
  if (value.length > LIMITS.value) throw new Error(`value must not exceed ${LIMITS.value} characters`);
}

function clampInt(value, fallback, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(number)));
}

function isAuthorized(request, token) {
  return isValidToken(token)
    && request.headers.get("Authorization") === `Bearer ${token}`;
}

function isAuthorizedUrlPath(pathname, token) {
  return isValidToken(token) && pathname === `/mcp/${token}`;
}

function isValidToken(token) {
  return typeof token === "string"
    && token.length >= MIN_TOKEN_LENGTH
    && TOKEN_PATTERN.test(token);
}

function landingPage() {
  return new Response([
    "personal-ai-memory Lite is running.",
    "",
    "MCP endpoint: /mcp (Bearer) or /mcp/<MEMORY_TOKEN> (URL-only clients).",
    "Keep MEMORY_TOKEN secret. This page never displays it.",
  ].join("\n"), {
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
  });
}

function safeError(error) { return (error instanceof Error ? error.message : String(error)).slice(0, 500); }
function rpcResult(id, result) { return { jsonrpc: "2.0", id, result }; }
function rpcError(id, code, message) { return { jsonrpc: "2.0", id, error: { code, message } }; }

function corsHeaders(env) {
  const headers = {
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    Vary: "Origin",
  };
  if (env.ALLOWED_ORIGIN) headers["Access-Control-Allow-Origin"] = env.ALLOWED_ORIGIN;
  return headers;
}

function jsonResponse(body, status, env) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...corsHeaders(env) },
  });
}

function corsResponse(env) { return new Response(null, { status: 204, headers: corsHeaders(env) }); }
function sseInit(env) {
  const payload = JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} });
  return new Response(`data: ${payload}\n\n`, {
    headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", ...corsHeaders(env) },
  });
}
// Generated below from src/update-notice.js
// KV operational state has a key longer than the public 200-character limit.
// It cannot be created, read or deleted through the memory tools.
const NOTICE_DAY = 86_400_000;
const NOTICE_QUIET_PERIOD = 30 * NOTICE_DAY;
const checkedBindings = new WeakMap();
function noticeKey(profile) {
  return ("__personal_ai_memory_internal_version_check__" + profile).padEnd(201, "_");
}
function isNoticeKey(key) {
  return key === noticeKey("lite") || key === noticeKey("v8");
}

function revision(profile, version) {
  if (typeof version !== "string" || version.length > 40) return null;
  const pattern = profile === "lite" ? /^lite-public\.(0|[1-9]\d{0,5})$/ :
    /^8\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})-public\.(0|[1-9]\d{0,5})$/;
  return pattern.exec(version)?.slice(1).map(Number) || null;
}

function later(profile, version, installed) {
  const a = revision(profile, version);
  const b = revision(profile, installed);
  if (!a || !b) return false;
  const i = a.findIndex((value,index) => value !== b[index]);
  return i >= 0 && a[i] > b[i];
}

async function updateNotice(env, profile, installed, request = fetch, now = Date.now()) {
  const kv = env.MEMORY;
  if (!kv || String(env.MCP_UPDATE_CHECK) === "0") return;
  try {
    const recent = checkedBindings.get(kv) || {};
    if (now < recent[profile]) return;
    recent[profile] = now + NOTICE_DAY;
    checkedBindings.set(kv, recent);
    const key = noticeKey(profile);
    const raw = await kv.get(key);
    const previous = raw === null ? {} : JSON.parse(raw);
    // Never overwrite pre-existing unrelated KV data.
    if (raw !== null && previous?.schema !== "version-check/1") return;
    if (Number.isSafeInteger(previous.at) && previous.at <= now && now - previous.at < NOTICE_DAY) {
      recent[profile] = previous.at + NOTICE_DAY;
      return;
    }
    const shown = later(profile, previous.shown, installed) ? previous.shown : installed;
    let next;
    try {
      const response = await request("https://raw.githubusercontent.com/camellia041002/personal-ai-memory/main/updates.json", {
        redirect:"error", credentials:"omit", signal:AbortSignal.timeout(2500),
      });
      if (response.ok && Number(response.headers.get("content-length")) <= 4096) {
        const body = await response.text();
        if (body.length <= 4096) {
          const meta = JSON.parse(body);
          if (meta?.project === "personal-ai-memory" && meta.channel === "stable" &&
              later(profile, meta[profile]?.version, shown)) next = meta[profile];
        }
      }
    } catch { /* Cache failed attempts too. */ }
    // Migrate an old cache only once. Daily checks must never move the quiet period.
    const last = previous.notifiedAt === undefined && previous.shown ? previous.at : previous.notifiedAt;
    const notifiedAt = Number.isSafeInteger(last) && last <= now ? last : null;
    if (next && next.important !== true && notifiedAt !== null && now - notifiedAt < NOTICE_QUIET_PERIOD) {
      next = undefined;
    }
    await kv.put(key, JSON.stringify({
      schema:"version-check/1", at:now, shown:next?.version || shown, notifiedAt:next ? now : notifiedAt
    }));
    if (!next) return;
    const title = profile === "lite" ? "Lite" : "V8";
    const kind = next.important === true ? "重要修复" : "可选更新";
    return {type:"text", text:"【记忆库 " + title + " " + kind + "】" + installed + " → " +
      next.version + "。仅为版本提示，请勿写入记忆。升级前请和对方确认。https://github.com/camellia041002/personal-ai-memory/tree/main/" + profile};
  } catch {
    return;
  }
}
