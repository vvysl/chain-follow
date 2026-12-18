// Сайт: API и раздача собранного интерфейса. Запуск: npm run web
import { serve } from "@hono/node-server";
import { getConnInfo } from "@hono/node-server/conninfo";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { streamSSE } from "hono/streaming";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { botConfig } from "../bot/config.js";
import { CHAINS } from "../bot/chains.js";
import { cleanupVisitors, createVisitor, deleteVisitor, renewSession, sessionUser, SESSION_TTL, visitorCount } from "../bot/sessions.js";
import {
  ADDRESS, addWallet, explore, feedFor, getUser, syncCurated, lookupToken, removeWallet, renameWallet, walletsOf, walletsWithStats,
} from "../bot/service.js";
import { checkIdea, overview, POPULAR, searchTokens, type IdeaCheck, type Side } from "../bot/idea.js";
import { aiBusy, aiConfig, ask, takeDailySlot, type ChatMessage } from "./assistant.js";
import { tg } from "../bot/telegram.js";
import { webConfig } from "./config.js";
import { allow } from "./limit.js";

type Env = { Variables: { userId: number; sessionId: string } };
const app = new Hono<Env>();
const COOKIE = "wi_session";
const secure = webConfig.publicUrl.startsWith("https://");

// ---------- общее ----------
app.use("*", async (c, next) => {
  await next();
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "no-referrer");
  c.header("X-Frame-Options", "DENY");
  c.header("Content-Security-Policy",
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; " +
    "frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  if (c.req.path.startsWith("/api/")) c.header("Cache-Control", "no-store");
});

const json = <T,>(c: Context, body: T, status: 200 | 400 | 401 | 403 | 404 | 429 | 500 | 503 = 200) => c.json(body as object, status);
const error = (c: Context, message: string, status: 400 | 401 | 403 | 404 | 429 | 500 | 503 = 400) => json(c, { error: message }, status);

function clientIp(c: Context): string {
  if (webConfig.trustProxy) {
    const h = c.req.header("cf-connecting-ip") ?? c.req.header("x-forwarded-for")?.split(",")[0]?.trim();
    if (h) return h;
  }
  try {
    return getConnInfo(c).remote.address ?? "неизвестно";
  } catch {
    return "неизвестно";
  }
}

// Запросы, меняющие данные, принимаем только со страниц самого сайта.
app.use("/api/*", async (c, next) => {
  if (c.req.method !== "GET" && c.req.method !== "HEAD") {
    const origin = c.req.header("origin");
    let host = "";
    try { host = origin ? new URL(origin).host : ""; } catch { /* неверный заголовок */ }
    const own = webConfig.publicUrl ? new URL(webConfig.publicUrl).host : c.req.header("host");
    // chainfollow.com и www.chainfollow.com — один и тот же сайт (Vercel перенаправляет с одного на другой)
    const bare = (h: string | undefined) => h?.replace(/^www\./, "");
    if (!host || bare(host) !== bare(own)) return error(c, "Request from another site.", 403);
  }
  await next();
});
// Вопросы ассистенту несут с собой историю разговора, поэтому им разрешаем тело побольше.
const smallBody = bodyLimit({ maxSize: 10_000, onError: (c) => error(c, "Request too large.", 400) });
const chatBody = bodyLimit({ maxSize: 64_000, onError: (c) => error(c, "The conversation is too long. Start a new one.", 400) });
app.use("/api/*", (c, next) => (c.req.path === "/api/idea/ask" ? chatBody(c, next) : smallBody(c, next)));

async function body(c: Context): Promise<Record<string, unknown>> {
  const b = await c.req.json().catch(() => null);
  return b && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : {};
}
const text = (v: unknown, max = 200) => (typeof v === "string" ? v.slice(0, max) : "");

// ---------- сессия посетителя ----------
// Регистрации нет: при первом заходе браузер получает анонимную сессию, список кошельков привязан к ней.
let botName: string | undefined;
async function botUsername(): Promise<string | undefined> {
  if (botName || !botConfig.token) return botName;
  try {
    botName = (await tg<{ username: string }>("getMe")).username;
  } catch (e) {
    console.error("[web] getMe:", (e as Error).message);
  }
  return botName;
}

const setSessionCookie = (c: Context, id: string) =>
  setCookie(c, COOKIE, id, { httpOnly: true, sameSite: "Lax", secure, path: "/", maxAge: Math.floor(SESSION_TTL / 1000) });

app.use("/api/*", async (c, next) => {
  if (c.req.path === "/api/health") return next();
  const id = getCookie(c, COOKIE);
  const userId = id ? sessionUser(id) : null;
  if (userId !== null) {
    c.set("userId", userId);
    c.set("sessionId", id!);
    return next();
  }
  // Новую сессию выдаём только на /api/me, остальным запросам нужна уже готовая.
  if (c.req.path !== "/api/me") return error(c, "Session expired. Reload the page.", 401);
  if (!allow(`new:${clientIp(c)}`, 10, 3_600_000)) return error(c, "Too many new sessions from your network. Try again later.", 429);
  if (visitorCount() >= webConfig.maxVisitors) return error(c, "The service is full right now. Try again later.", 503);
  const v = createVisitor();
  setSessionCookie(c, v.sessionId);
  c.set("userId", v.userId);
  c.set("sessionId", v.sessionId);
  await next();
});

app.get("/api/health", (c) => json(c, { ok: true }));

app.get("/api/me", async (c) => {
  const user = getUser(c.get("userId"));
  if (!user) return error(c, "Session expired. Reload the page.", 401);
  // Продлеваем ту сессию, по которой прошёл запрос. Куку из запроса брать нельзя: если она устарела,
  // выше уже выдана новая, и старая её перезаписала бы — человек застрял бы на «Session expired».
  const id = c.get("sessionId");
  renewSession(id);
  setSessionCookie(c, id);
  return json(c, {
    maxWallets: botConfig.maxWallets, bot: await botUsername() ?? null, ai: aiConfig.enabled,
    chains: CHAINS.map((x) => ({ id: x.id, name: x.name, explorer: x.explorer })),
  });
});

app.delete("/api/me", (c) => {
  deleteVisitor(c.get("userId"));
  deleteCookie(c, COOKIE, { path: "/" });
  return json(c, { ok: true });
});

const mutate = (c: Context<Env>) => allow(`mut:${c.get("userId")}`, 60, 60_000);

app.get("/api/wallets", (c) => json(c, { wallets: walletsWithStats(c.get("userId")) }));

app.post("/api/wallets", async (c) => {
  if (!mutate(c)) return error(c, "Too fast, wait a minute.", 429);
  const b = await body(c);
  const r = addWallet(c.get("userId"), text(b.address, 100).trim(), text(b.name, 100));
  return r.ok ? json(c, r) : error(c, r.error);
});

app.patch("/api/wallets/:address", async (c) => {
  if (!mutate(c)) return error(c, "Too fast, wait a minute.", 429);
  const r = renameWallet(c.get("userId"), c.req.param("address"), text((await body(c)).name, 100));
  return r.ok ? json(c, r) : error(c, r.error, 404);
});

app.delete("/api/wallets/:address", (c) => {
  if (!mutate(c)) return error(c, "Too fast, wait a minute.", 429);
  const r = removeWallet(c.get("userId"), c.req.param("address"));
  return r.ok ? json(c, r) : error(c, r.error, 404);
});

app.get("/api/market", async (c) => json(c, await overview()));
app.get("/api/explore", (c) => json(c, { wallets: explore(c.get("userId")) }));

app.get("/api/feed", (c) => {
  const q = c.req.query();
  const rows = feedFor(c.get("userId"), {
    chain: q.chain, side: q.side, wallet: q.wallet, minUsd: q.minUsd ? Number(q.minUsd) : undefined,
    limit: q.limit ? Number(q.limit) : 100,
  });
  return json(c, { trades: rows });
});

const lookups = new Map<string, { at: number; value: unknown }>();
app.get("/api/token/:address", async (c) => {
  const userId = c.get("userId");
  const address = c.req.param("address").trim();
  if (!ADDRESS.test(address)) return error(c, "A token address starts with 0x and has 40 more characters.");
  const key = `${userId}:${address.toLowerCase()}`;
  const cached = lookups.get(key);
  if (cached && Date.now() - cached.at < 20_000) return json(c, cached.value as object);
  if (!allow(`lookup:${userId}`, 12, 60_000)) return error(c, "Too many lookups, wait a minute.", 429);
  const mine = walletsOf(userId);
  const r = await lookupToken(address, mine);
  const value = { ...r, wallets: mine.length };
  lookups.set(key, { at: Date.now(), value });
  if (lookups.size > 500) lookups.delete(lookups.keys().next().value!);
  return json(c, value);
});

// ---------- проверка идеи ----------
app.get("/api/idea/popular", (c) =>
  json(c, { popular: POPULAR.map((p) => ({ id: p.id, label: p.label, note: p.note, chain: p.tokens[0]!.chain, address: p.tokens[0]!.address })) }));

app.get("/api/idea/search", async (c) => {
  const q = (c.req.query("q") ?? "").trim().slice(0, 60);
  if (q.length < 2) return error(c, "Type a ticker, a name or a token address.");
  if (!allow(`search:${c.get("userId")}`, 30, 60_000)) return error(c, "Too many searches, wait a minute.", 429);
  try {
    return json(c, { tokens: await searchTokens(q) });
  } catch (e) {
    console.error("[web] search:", (e as Error).message);
    return error(c, "Search is unavailable right now. Paste the token address instead.", 503);
  }
});

// Последняя проверка каждого человека: ассистент отвечает по ней же, не собирая данные заново на каждый вопрос.
const checks = new Map<string, IdeaCheck>();
const checkKey = (userId: number, chain: string, token: string, side: Side) => `${userId}:${chain}:${token.toLowerCase()}:${side}`;
function remember(userId: number, r: IdeaCheck) {
  checks.set(checkKey(userId, r.token.chain, r.token.address, r.side), r);
  if (checks.size > 1000) checks.delete(checks.keys().next().value!);
}

app.get("/api/idea", async (c) => {
  const q = c.req.query();
  const side = q.side === "sell" ? "sell" : "buy";
  if (!ADDRESS.test(q.token ?? "")) return error(c, "A token address starts with 0x and has 40 more characters.");
  if (!allow(`idea:${c.get("userId")}`, 20, 60_000)) return error(c, "Too many checks, wait a minute.", 429);
  const r = await checkIdea(c.get("userId"), q.chain ?? "", q.token!, side);
  if (r) remember(c.get("userId"), r);
  return r ? json(c, r) : error(c, "This is not a token on that network.", 404);
});

// Вопрос ассистенту. Ответ идёт потоком (server-sent events): text — кусок ответа, error — сообщение об ошибке, done — конец.
app.post("/api/idea/ask", async (c) => {
  if (!aiConfig.enabled) return error(c, "The assistant is not switched on yet.", 503);
  const userId = c.get("userId");
  const b = await body(c);
  const side: Side = b.side === "sell" ? "sell" : "buy";
  const chain = text(b.chain, 10), token = text(b.token, 42);
  if (!ADDRESS.test(token)) return error(c, "A token address starts with 0x and has 40 more characters.");
  const raw = Array.isArray(b.messages) ? b.messages.slice(-12) : [];
  const messages: ChatMessage[] = [];
  for (const m of raw) {
    const role = (m as { role?: unknown })?.role, content = (m as { content?: unknown })?.content;
    if ((role !== "user" && role !== "assistant") || typeof content !== "string" || !content.trim()) return error(c, "Bad message.");
    messages.push({ role, content: content.slice(0, role === "user" ? 1500 : 4000) });
  }
  // Разговор начинается и заканчивается вопросом человека; роли чередуются.
  while (messages[0]?.role === "assistant") messages.shift();
  if (!messages.length || messages[messages.length - 1]!.role !== "user") return error(c, "Ask a question first.");
  if (messages.some((m, i) => i > 0 && m.role === messages[i - 1]!.role)) return error(c, "Bad conversation.");
  if (!allow(`ask:${userId}`, 8, 10 * 60_000) || !allow(`askh:${userId}`, 30, 3_600_000)) {
    return error(c, "You have asked a lot in a short time. Wait a few minutes.", 429);
  }
  let r = checks.get(checkKey(userId, chain, token, side));
  if (!r || Date.now() - r.checkedAt > 10 * 60_000) {
    r = (await checkIdea(userId, chain, token, side)) ?? undefined;
    if (!r) return error(c, "This is not a token on that network.", 404);
    remember(userId, r);
  }
  if (aiBusy()) return error(c, "The assistant is answering other people right now. Try again in a minute.", 503);
  if (!takeDailySlot()) return error(c, "The assistant has reached today's limit. Try again tomorrow.", 503);
  const check = r;
  return streamSSE(c, async (s) => {
    const abort = new AbortController();
    s.onAbort(() => abort.abort());
    try {
      await ask(check, messages, (t) => s.writeSSE({ event: "text", data: JSON.stringify(t) }), abort.signal);
      await s.writeSSE({ event: "done", data: "{}" });
    } catch (e) {
      if (abort.signal.aborted) return;
      console.error("[ai]", (e as Error).message);
      await s.writeSSE({ event: "error", data: JSON.stringify("The assistant is unavailable right now. Try again in a minute.") });
    }
  });
});

app.all("/api/*", (c) => error(c, "Not found.", 404));

// ---------- интерфейс ----------
// Интерфейс живёт по адресу /app/ (так его открывает Vercel); без префикса тоже отдаём.
app.use("*", serveStatic({ root: webConfig.staticDir, rewriteRequestPath: (p) => p.replace(/^\/app(?=\/|$)/, "") }));
app.get("*", serveStatic({ path: `${webConfig.staticDir}/index.html` }));

app.onError((e, c) => {
  console.error("[web]", c.req.method, c.req.path, e);
  return error(c, "Something went wrong. Please try again.", 500);
});

syncCurated();
cleanupVisitors();
setInterval(cleanupVisitors, 3_600_000);

serve({ fetch: app.fetch, port: webConfig.port, hostname: webConfig.host }, (i) => {
  console.log(`[web] http://${webConfig.host === "0.0.0.0" ? "localhost" : webConfig.host}:${i.port}`);
});
