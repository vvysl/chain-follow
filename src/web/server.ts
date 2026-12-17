// Сайт: API и раздача собранного интерфейса. Запуск: npm run web
import { serve } from "@hono/node-server";
import { getConnInfo } from "@hono/node-server/conninfo";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { botConfig } from "../bot/config.js";
import { CHAINS } from "../bot/chains.js";
import { checkLogin, endSession, sessionUser, SESSION_TTL, startLogin } from "../bot/login.js";
import {
  ADDRESS, addWallet, feedFor, getUser, lookupToken, removeWallet, renameWallet, setMinUsd, walletsOf, walletsWithStats,
} from "../bot/service.js";
import { tg } from "../bot/telegram.js";
import { webConfig } from "./config.js";
import { allow } from "./limit.js";

type Env = { Variables: { userId: number } };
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

function describeBrowser(ua: string): string {
  const browser = /Edg\//.test(ua) ? "Edge" : /OPR\//.test(ua) ? "Opera" : /Firefox\//.test(ua) ? "Firefox"
    : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "браузер";
  const os = /Windows/.test(ua) ? "Windows" : /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iOS"
    : /Mac OS X/.test(ua) ? "macOS" : /Linux/.test(ua) ? "Linux" : "неизвестная система";
  return `${browser}, ${os}`;
}

// Запросы, меняющие данные, принимаем только со страниц самого сайта.
app.use("/api/*", async (c, next) => {
  if (c.req.method !== "GET" && c.req.method !== "HEAD") {
    const origin = c.req.header("origin");
    let host = "";
    try { host = origin ? new URL(origin).host : ""; } catch { /* неверный заголовок */ }
    const own = webConfig.publicUrl ? new URL(webConfig.publicUrl).host : c.req.header("host");
    if (!host || host !== own) return error(c, "Запрос с чужого сайта.", 403);
  }
  await next();
});
app.use("/api/*", bodyLimit({ maxSize: 10_000, onError: (c) => error(c, "Слишком большой запрос.", 400) }));

async function body(c: Context): Promise<Record<string, unknown>> {
  const b = await c.req.json().catch(() => null);
  return b && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : {};
}
const text = (v: unknown, max = 200) => (typeof v === "string" ? v.slice(0, max) : "");

// ---------- вход ----------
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

app.post("/api/auth/start", async (c) => {
  if (!allow(`start:${clientIp(c)}`, 10, 60_000)) return error(c, "Слишком много попыток, подожди минуту.", 429);
  const bot = await botUsername();
  if (!bot) return error(c, "Бот не настроен: в .env нет BOT_TOKEN или Telegram недоступен.", 503);
  const token = startLogin({ browser: describeBrowser(c.req.header("user-agent") ?? ""), ip: clientIp(c), at: Date.now() });
  return json(c, { token, url: `https://t.me/${bot}?start=login_${token}`, bot });
});

app.post("/api/auth/poll", async (c) => {
  if (!allow(`poll:${clientIp(c)}`, 90, 60_000)) return error(c, "Слишком много запросов.", 429);
  const token = text((await body(c)).token, 64);
  if (!/^[0-9a-f]{32}$/.test(token)) return error(c, "Неверный код.");
  const r = checkLogin(token);
  if (r.status !== "ok") return json(c, { status: r.status });
  setCookie(c, COOKIE, r.sessionId, {
    httpOnly: true, sameSite: "Lax", secure, path: "/", maxAge: Math.floor(SESSION_TTL / 1000),
  });
  return json(c, { status: "ok" });
});

app.post("/api/logout", (c) => {
  const id = getCookie(c, COOKIE);
  if (id) endSession(id);
  deleteCookie(c, COOKIE, { path: "/" });
  return json(c, { ok: true });
});

// ---------- всё, что требует входа ----------
app.use("/api/*", async (c, next) => {
  if (c.req.path.startsWith("/api/auth/") || c.req.path === "/api/health" || c.req.path === "/api/logout") return next();
  const id = getCookie(c, COOKIE);
  const userId = id ? sessionUser(id) : null;
  if (userId === null) return error(c, "Нужно войти.", 401);
  c.set("userId", userId);
  await next();
});

app.get("/api/health", (c) => json(c, { ok: true }));

app.get("/api/me", async (c) => {
  const user = getUser(c.get("userId"));
  if (!user) return error(c, "Нужно войти.", 401);
  return json(c, {
    id: user.id, minUsd: user.min_usd, botActive: Boolean(user.active),
    maxWallets: botConfig.maxWallets, bot: await botUsername() ?? null,
    chains: CHAINS.map((x) => ({ id: x.id, name: x.name, explorer: x.explorer })),
  });
});

app.put("/api/settings", async (c) => {
  const b = await body(c);
  const r = setMinUsd(c.get("userId"), Number(b.minUsd));
  return r.ok ? json(c, r) : error(c, r.error);
});

const mutate = (c: Context<Env>) => allow(`mut:${c.get("userId")}`, 60, 60_000);

app.get("/api/wallets", (c) => json(c, { wallets: walletsWithStats(c.get("userId")) }));

app.post("/api/wallets", async (c) => {
  if (!mutate(c)) return error(c, "Слишком часто, подожди минуту.", 429);
  const b = await body(c);
  const r = addWallet(c.get("userId"), text(b.address, 100).trim(), text(b.name, 100));
  return r.ok ? json(c, r) : error(c, r.error);
});

app.patch("/api/wallets/:address", async (c) => {
  if (!mutate(c)) return error(c, "Слишком часто, подожди минуту.", 429);
  const r = renameWallet(c.get("userId"), c.req.param("address"), text((await body(c)).name, 100));
  return r.ok ? json(c, r) : error(c, r.error, 404);
});

app.delete("/api/wallets/:address", (c) => {
  if (!mutate(c)) return error(c, "Слишком часто, подожди минуту.", 429);
  const r = removeWallet(c.get("userId"), c.req.param("address"));
  return r.ok ? json(c, r) : error(c, r.error, 404);
});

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
  if (!ADDRESS.test(address)) return error(c, "Нужен адрес токена: 0x и 40 символов.");
  const key = `${userId}:${address.toLowerCase()}`;
  const cached = lookups.get(key);
  if (cached && Date.now() - cached.at < 20_000) return json(c, cached.value as object);
  if (!allow(`lookup:${userId}`, 12, 60_000)) return error(c, "Слишком много проверок, подожди минуту.", 429);
  const mine = walletsOf(userId);
  const r = await lookupToken(address, mine);
  const value = { ...r, wallets: mine.length };
  lookups.set(key, { at: Date.now(), value });
  if (lookups.size > 500) lookups.delete(lookups.keys().next().value!);
  return json(c, value);
});

app.all("/api/*", (c) => error(c, "Нет такого адреса.", 404));

// ---------- интерфейс ----------
app.use("*", serveStatic({ root: webConfig.staticDir }));
app.get("*", serveStatic({ path: `${webConfig.staticDir}/index.html` }));

app.onError((e, c) => {
  console.error("[web]", c.req.method, c.req.path, e);
  return error(c, "Внутренняя ошибка, попробуй ещё раз.", 500);
});

serve({ fetch: app.fetch, port: webConfig.port, hostname: webConfig.host }, (i) => {
  console.log(`[web] http://${webConfig.host === "0.0.0.0" ? "localhost" : webConfig.host}:${i.port}` +
    (botConfig.token ? "" : " — нет BOT_TOKEN, вход не заработает"));
});
