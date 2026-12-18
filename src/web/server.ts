// Сайт: API и раздача собранного интерфейса. Запуск: npm run web
import { serve } from "@hono/node-server";
import { getConnInfo } from "@hono/node-server/conninfo";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { botConfig } from "../bot/config.js";
import { CHAINS } from "../bot/chains.js";
import { cleanupVisitors, createVisitor, deleteVisitor, renewSession, sessionUser, SESSION_TTL, visitorCount } from "../bot/sessions.js";
import {
  ADDRESS, addWallet, explore, feedFor, getUser, syncCurated, lookupToken, removeWallet, renameWallet, walletsOf, walletsWithStats,
} from "../bot/service.js";
import { checkIdea, POPULAR, searchTokens } from "../bot/idea.js";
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
app.use("/api/*", bodyLimit({ maxSize: 10_000, onError: (c) => error(c, "Request too large.", 400) }));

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
    maxWallets: botConfig.maxWallets, bot: await botUsername() ?? null,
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

app.get("/api/idea", async (c) => {
  const q = c.req.query();
  const side = q.side === "sell" ? "sell" : "buy";
  if (!ADDRESS.test(q.token ?? "")) return error(c, "A token address starts with 0x and has 40 more characters.");
  if (!allow(`idea:${c.get("userId")}`, 20, 60_000)) return error(c, "Too many checks, wait a minute.", 429);
  const r = await checkIdea(c.get("userId"), q.chain ?? "", q.token!, side);
  return r ? json(c, r) : error(c, "This is not a token on that network.", 404);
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
