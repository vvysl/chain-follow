// Общая логика бота и сайта: кошельки, настройки, лента сделок, проверка токена.
// Всё, что видит пользователь, берётся отсюда, чтобы бот и сайт отвечали одинаково.
import { CHAINS, type Chain } from "./chains.js";
import { botConfig } from "./config.js";
import { CURATED } from "./curated.js";
import { db } from "./db.js";
import { pad, rpc } from "./rpc.js";
import { tokenMeta } from "./trade.js";

export const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
export const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

export type User = { id: number; min_usd: number; active: number };
export type Wallet = { address: string; name: string; added_at: number };
export type Fail = { ok: false; error: string };
const fail = (error: string): Fail => ({ ok: false, error });

export const isAllowed = (id: number) => !botConfig.allowedIds.length || botConfig.allowedIds.includes(String(id));

export function ensureUser(id: number): User {
  db.prepare(`INSERT INTO users (id, min_usd, created_at) VALUES (?, ?, ?)
              ON CONFLICT(id) DO UPDATE SET active = 1`).run(id, botConfig.defaultMinUsd, Date.now());
  return getUser(id)!;
}
export const getUser = (id: number) =>
  db.prepare("SELECT id, min_usd, active FROM users WHERE id = ?").get(id) as User | undefined;
export const walletsOf = (id: number) =>
  db.prepare("SELECT address, name, added_at FROM wallets WHERE user_id = ? ORDER BY added_at").all(id) as Wallet[];

// Бот следит за кошельками в своём процессе; сайт сообщает ему об изменениях через эту отметку.
export const bumpWallets = () =>
  db.prepare("INSERT OR REPLACE INTO state VALUES ('wallets_version', ?)").run(`${Date.now()}.${Math.random()}`);
export const walletsVersion = () =>
  (db.prepare("SELECT value FROM state WHERE key = 'wallets_version'").get() as { value: string } | undefined)?.value ?? "";

// Имена вводят люди и они попадают в чужие сообщения: убираем невидимые и управляющие символы.
export const cleanName = (s: string) => s.replace(/[\p{C}\p{Z}]+/gu, " ").trim().slice(0, 40);

export function addWallet(userId: number, raw: string, name: string): { ok: true; address: string; name: string; created: boolean } | Fail {
  if (!ADDRESS.test(raw)) return fail("An address must start with 0x and have 40 characters after it.");
  const address = raw.toLowerCase();
  const mine = walletsOf(userId);
  const same = mine.find((w) => w.address === address);
  if (!same && mine.length >= botConfig.maxWallets) {
    return fail(`You can follow up to ${botConfig.maxWallets} wallets. Remove one first.`);
  }
  const title = cleanName(name) || same?.name || short(address);
  if (mine.some((w) => w.address !== address && w.name.toLowerCase() === title.toLowerCase())) {
    return fail(`The name “${title}” is already used by another wallet.`);
  }
  db.prepare(`INSERT INTO wallets VALUES (?, ?, ?, ?)
              ON CONFLICT(user_id, address) DO UPDATE SET name = excluded.name`).run(userId, address, title, Date.now());
  if (!same) bumpWallets();
  return { ok: true, address, name: title, created: !same };
}

export function renameWallet(userId: number, address: string, name: string) {
  const w = walletsOf(userId).find((x) => x.address === address.toLowerCase());
  if (!w) return fail("Wallet not found.");
  return addWallet(userId, w.address, cleanName(name) || short(w.address));
}

export function removeWallet(userId: number, key: string): { ok: true; name: string } | Fail {
  const k = key.trim().toLowerCase();
  const found = walletsOf(userId).find((w) => w.address === k || w.name.toLowerCase() === k);
  if (!found) return fail("I could not find that wallet.");
  db.prepare("DELETE FROM wallets WHERE user_id = ? AND address = ?").run(userId, found.address);
  bumpWallets();
  return { ok: true, name: found.name };
}

export function setMinUsd(userId: number, value: number): { ok: true; minUsd: number } | Fail {
  if (!Number.isFinite(value) || value < 0 || value > 1e9) return fail("Enter a number from 0 to 1,000,000,000.");
  db.prepare("UPDATE users SET min_usd = ? WHERE id = ?").run(value, userId);
  return { ok: true, minUsd: value };
}

export type WalletStats = Wallet & { trades: number; lastTs: number | null };
export const walletsWithStats = (userId: number) =>
  db.prepare(`
    SELECT w.address, w.name, w.added_at,
      (SELECT COUNT(*) FROM trades t WHERE t.wallet = w.address AND t.ts >= w.added_at - 60000) AS trades,
      (SELECT MAX(t.ts) FROM trades t WHERE t.wallet = w.address AND t.ts >= w.added_at - 60000) AS lastTs
    FROM wallets w WHERE w.user_id = ? ORDER BY w.added_at`).all(userId) as WalletStats[];

// ---------- готовый список (Explore) ----------
// Эти кошельки всегда под наблюдением: у системного пользователя 0. Уведомления ему не шлются (id не больше 0),
// а сайт показывает их свежие сделки ещё до подписки.
export function syncCurated() {
  const now = Date.now();
  db.prepare("INSERT OR IGNORE INTO users (id, min_usd, created_at) VALUES (0, 0, ?)").run(now);
  db.prepare("UPDATE users SET active = 1 WHERE id = 0").run();
  const have = new Set(walletsOf(0).map((w) => w.address));
  const want = new Set(CURATED.map((c) => c.address));
  let changed = false;
  for (const c of CURATED) {
    if (have.has(c.address)) continue;
    db.prepare("INSERT INTO wallets VALUES (0, ?, ?, ?)").run(c.address, c.name, now);
    changed = true;
  }
  for (const a of have) {
    if (want.has(a)) continue;
    db.prepare("DELETE FROM wallets WHERE user_id = 0 AND address = ?").run(a);
    changed = true;
  }
  if (changed) bumpWallets();
}

export type ExploreTrade = Omit<FeedRow, "wallet" | "walletName" | "id">;
export type ExploreRow = {
  address: string; name: string; note: string; following: boolean;
  trades30d: number; lastTs: number | null; recent: ExploreTrade[];
};

export function explore(userId: number): ExploreRow[] {
  const mine = new Set(walletsOf(userId).map((w) => w.address));
  const since = Date.now() - 30 * 86_400_000;
  const count = db.prepare("SELECT COUNT(*) AS n, MAX(ts) AS last FROM trades WHERE wallet = ? AND ts >= ?");
  const recent = db.prepare(`
    SELECT chain, tx, side, token, symbol, amount, quote_token AS quoteToken, quote_symbol AS quoteSymbol,
           quote_amount AS quoteAmount, usd, ts
    FROM trades WHERE wallet = ? ORDER BY ts DESC, id DESC LIMIT 5`);
  return CURATED.map((c) => {
    const k = count.get(c.address, since) as { n: number; last: number | null };
    return {
      address: c.address, name: c.name, note: c.note, following: mine.has(c.address),
      trades30d: k.n, lastTs: k.last, recent: recent.all(c.address) as ExploreTrade[],
    };
  });
}

// ---------- лента ----------
export type FeedRow = {
  id: number; chain: string; tx: string; wallet: string; walletName: string; side: "buy" | "sell" | "swap";
  token: string; symbol: string; amount: number; quoteToken: string; quoteSymbol: string; quoteAmount: number;
  usd: number | null; ts: number;
};
export type FeedFilter = { chain?: string; side?: string; minUsd?: number; wallet?: string; limit?: number };

// Только сделки кошельков пользователя и только после того, как он их добавил.
export function feedFor(userId: number, f: FeedFilter): FeedRow[] {
  const where = ["w.user_id = ?", "t.ts >= w.added_at - 60000"];
  const args: (string | number)[] = [userId];
  if (f.chain && CHAINS.some((c) => c.id === f.chain)) (where.push("t.chain = ?"), args.push(f.chain));
  if (f.side && ["buy", "sell", "swap"].includes(f.side)) (where.push("t.side = ?"), args.push(f.side));
  if (f.wallet && ADDRESS.test(f.wallet)) (where.push("t.wallet = ?"), args.push(f.wallet.toLowerCase()));
  if (f.minUsd && f.minUsd > 0) (where.push("(t.usd IS NULL OR t.usd >= ?)"), args.push(f.minUsd));
  const limit = Math.min(Math.max(Math.floor(f.limit ?? 100), 1), 500);
  const rows = db.prepare(`
    SELECT t.id, t.chain, t.tx, t.wallet, w.name AS walletName, t.side, t.token, t.symbol, t.amount,
           t.quote_token AS quoteToken, t.quote_symbol AS quoteSymbol, t.quote_amount AS quoteAmount, t.usd, t.ts
    FROM trades t JOIN wallets w ON w.address = t.wallet
    WHERE ${where.join(" AND ")} ORDER BY t.ts DESC, t.id DESC LIMIT ${limit}`).all(...args);
  return rows as FeedRow[];
}

// ---------- проверка токена ----------
export type TokenHolder = {
  name: string; address: string; held: number | null; bought: number; sold: number; boughtUsd: number; soldUsd: number;
};
export type TokenFact = {
  chain: string; chainName: string; symbol: string; token: string; explorerUrl: string;
  holders: TokenHolder[]; quiet: number; unknown: number;
};

export async function lookupToken(address: string, mine: Wallet[]): Promise<{ found: TokenFact[]; unavailable: string[] }> {
  const token = address.toLowerCase();
  const checks = await Promise.allSettled(CHAINS.map(async (chain) => ({ chain, meta: await tokenMeta(chain, token) })));
  const found: TokenFact[] = [];
  for (const c of checks) {
    if (c.status === "fulfilled" && c.value.meta) found.push(await tokenFacts(c.value.chain, token, c.value.meta, mine));
  }
  const unavailable = CHAINS.filter((_, i) => checks[i]!.status === "rejected").map((c) => c.name);
  return { found, unavailable };
}

async function tokenFacts(chain: Chain, token: string, meta: { symbol: string; decimals: number }, mine: Wallet[]): Promise<TokenFact> {
  const id = token === chain.wrapped ? "native" : token;
  let balances: (string | null)[];
  try {
    balances = await rpc(chain, mine.map((w) =>
      ["eth_call", [{ to: token, data: `0x70a08231${pad(w.address).slice(2)}` }, "latest"]] as [string, unknown[]]), true);
  } catch {
    balances = mine.map(() => null);
  }
  const query = db.prepare(`
    SELECT TOTAL(bought) AS bought, TOTAL(sold) AS sold, COUNT(*) AS n, TOTAL(bu) AS bu, TOTAL(su) AS su FROM (
      SELECT CASE WHEN side <> 'sell' THEN amount ELSE 0 END AS bought, CASE WHEN side = 'sell' THEN amount ELSE 0 END AS sold,
             CASE WHEN side <> 'sell' THEN usd END AS bu, CASE WHEN side = 'sell' THEN usd END AS su
      FROM trades WHERE chain = @chain AND wallet = @wallet AND token = @token
      UNION ALL
      SELECT CASE WHEN side = 'sell' THEN quote_amount ELSE 0 END, CASE WHEN side <> 'sell' THEN quote_amount ELSE 0 END,
             CASE WHEN side = 'sell' THEN usd END, CASE WHEN side <> 'sell' THEN usd END
      FROM trades WHERE chain = @chain AND wallet = @wallet AND quote_token = @token)`);

  const holders: TokenHolder[] = [];
  let unknown = 0;
  mine.forEach((w, i) => {
    const raw = balances[i];
    const ok = Boolean(raw && raw !== "0x");
    if (!ok) unknown++;
    const held = ok ? Number(BigInt(raw!)) / 10 ** meta.decimals : 0;
    const t = query.get({ chain: chain.id, wallet: w.address, token: id }) as { bought: number; sold: number; n: number; bu: number; su: number };
    if (!held && !t.n) return;
    holders.push({ name: w.name, address: w.address, held: ok ? held : null, bought: t.bought, sold: t.sold, boughtUsd: t.bu, soldUsd: t.su });
  });
  return {
    chain: chain.id, chainName: chain.name, symbol: meta.symbol, token, explorerUrl: `${chain.explorer}/token/${token}`,
    holders, quiet: mine.length - holders.length, unknown,
  };
}
