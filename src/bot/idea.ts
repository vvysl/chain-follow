// Проверка идеи сделки: трейдер называет токен и направление (купить или продать),
// мы собираем факты за, против и то, чего не знаем. Вердикта «входить / не входить» нет.
// Все пороги и правила здесь, в коде: AI ничего не решает.
import { CHAINS, chainById, type Chain } from "./chains.js";
import { CURATED } from "./curated.js";
import { db } from "./db.js";
import { pad, rpc } from "./rpc.js";
import { ADDRESS, walletsOf } from "./service.js";
import { tokenMeta } from "./trade.js";

export type Side = "buy" | "sell";
export type Stance = "for" | "against" | "unknown";
export type Fact = { stance: Stance; title: string; detail: string; source: "market" | "contract" | "wallets" | "general" };

// Внешние источники: DexScreener (рынок) и GoPlus (проверка контракта). Оба бесплатные и без ключей.
const DS_CHAIN: Record<Chain["id"], string> = { eth: "ethereum", base: "base", arb: "arbitrum" };
const GP_CHAIN: Record<Chain["id"], string> = { eth: "1", base: "8453", arb: "42161" };
const DAY = 86_400_000;

// ---------- маленький кэш: внешние сервисы ограничивают частоту, а одну монету смотрят многие ----------
const cache = new Map<string, { at: number; value: unknown }>();
async function cached<T>(key: string, ttl: number, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.value as T;
  const value = await load();
  cache.set(key, { at: Date.now(), value });
  if (cache.size > 2000) cache.delete(cache.keys().next().value!);
  return value;
}

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

// Данные чужих сервисов недоверенные: числа проверяем, строки чистим и режем.
const num = (v: unknown): number | null => {
  const n = typeof v === "string" ? Number(v) : typeof v === "number" ? v : NaN;
  return Number.isFinite(n) ? n : null;
};
const str = (v: unknown, max = 40) => (typeof v === "string" ? v.replace(/[\p{C}]+/gu, " ").trim().slice(0, max) : "");
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

// ---------- поиск токена ----------
export type Candidate = {
  chain: Chain["id"]; chainName: string; address: string; symbol: string; name: string; liquidityUsd: number | null;
  verified?: boolean; // адрес взят из нашего списка известных монет, а не из поиска
  volume24h?: number | null; change24h?: number | null; createdAt?: number | null; // для сортировки списка
};

// Сводка пулов для строки поиска: ликвидность и объём суммой, изменение цены — у самого крупного пула, возраст — первый пул.
function stats(pairs: Pair[]): Pick<Candidate, "liquidityUsd" | "volume24h" | "change24h" | "createdAt"> {
  if (!pairs.length) return { liquidityUsd: null, volume24h: null, change24h: null, createdAt: null };
  const created = pairs.map((p) => p.createdAt).filter((x): x is number => x !== null);
  const sorted = [...pairs].sort((a, b) => (b.liquidityUsd ?? 0) - (a.liquidityUsd ?? 0));
  return {
    liquidityUsd: pairs.reduce((s, p) => s + (p.liquidityUsd ?? 0), 0), volume24h: pairs.reduce((s, p) => s + (p.volume24h ?? 0), 0),
    change24h: sorted.find((p) => p.change.h24 !== null)?.change.h24 ?? null, createdAt: created.length ? Math.min(...created) : null,
  };
}

// ---------- известные монеты ----------
// Адреса берём только из chains.ts (WETH сети и токены known), а не из результатов поиска: так подделку не подсунуть.
// Биткоин в этих сетях существует только в обёрнутом виде (WBTC, cbBTC), ETH для токенов — это WETH.
export type Popular = { id: string; label: string; note: string; aliases: string[]; tokens: { chain: Chain["id"]; address: string }[] };
const BRIDGED: Record<string, { label: string; note: string; aliases: string[] }> = {
  WBTC: { label: "Bitcoin", note: "wrapped (WBTC)", aliases: ["bitcoin", "btc", "wbtc", "wrapped bitcoin"] },
  CBBTC: { label: "Bitcoin", note: "Coinbase wrapped (cbBTC)", aliases: ["bitcoin", "btc", "cbbtc", "coinbase bitcoin"] },
  USDC: { label: "USDC", note: "USD Coin", aliases: ["usdc", "usd coin", "dollar"] },
  USDT: { label: "USDT", note: "Tether", aliases: ["usdt", "tether", "dollar"] },
  DAI: { label: "DAI", note: "Dai stablecoin", aliases: ["dai", "dollar"] },
};
export const POPULAR: Popular[] = (() => {
  const list: Popular[] = [{
    id: "eth", label: "Ethereum", note: "wrapped (WETH)", aliases: ["ethereum", "eth", "ether", "weth", "wrapped ether"],
    tokens: CHAINS.map((c) => ({ chain: c.id, address: c.wrapped })),
  }];
  for (const key of Object.keys(BRIDGED)) {
    const tokens = CHAINS.flatMap((c) =>
      Object.entries(c.known).filter(([, k]) => k.symbol.toUpperCase() === key).map(([address]) => ({ chain: c.id, address })));
    if (tokens.length) list.push({ id: key.toLowerCase(), ...BRIDGED[key]!, tokens });
  }
  return list;
})();
const isVerified = (chain: string, address: string) =>
  POPULAR.some((p) => p.tokens.some((t) => t.chain === chain && t.address === address));

async function popularMatches(query: string): Promise<Candidate[]> {
  const q = query.trim().toLowerCase();
  const hits = POPULAR.filter((p) => p.aliases.includes(q));
  const out: Candidate[] = [];
  for (const p of hits) {
    for (const t of p.tokens) {
      const chain = chainById(t.chain);
      const meta = await tokenMeta(chain, t.address).catch(() => null);
      if (!meta) continue;
      const pairs = await marketPairs(chain, t.address).catch(() => [] as Pair[]);
      out.push({
        chain: chain.id, chainName: chain.name, address: t.address, symbol: meta.symbol, name: `${p.label}, ${p.note}`,
        ...stats(pairs), verified: true,
      });
    }
  }
  return out;
}

type Pair = {
  chain: Chain["id"]; base: string; baseSymbol: string; baseName: string; quote: string; dex: string; url: string;
  quoteSymbol: string; quoteName: string; priceUsd: number | null; priceNative: number | null;
  liquidityUsd: number | null; volume24h: number | null; fdv: number | null;
  change: { h1: number | null; h6: number | null; h24: number | null };
  buys24h: number | null; sells24h: number | null; createdAt: number | null;
};

function parsePair(raw: unknown): Pair | null {
  const p = obj(raw);
  const chain = (Object.keys(DS_CHAIN) as Chain["id"][]).find((k) => DS_CHAIN[k] === p.chainId);
  const base = obj(p.baseToken), quote = obj(p.quoteToken);
  const baseAddr = str(base.address, 42).toLowerCase();
  if (!chain || !ADDRESS.test(baseAddr)) return null;
  const change = obj(p.priceChange), volume = obj(p.volume), liq = obj(p.liquidity), tx24 = obj(obj(p.txns).h24);
  const url = str(p.url, 200);
  return {
    chain, base: baseAddr, baseSymbol: str(base.symbol, 20), baseName: str(base.name, 40),
    quote: str(quote.address, 42).toLowerCase(), quoteSymbol: str(quote.symbol, 20), quoteName: str(quote.name, 40),
    dex: str(p.dexId, 30), priceNative: num(p.priceNative),
    url: url.startsWith("https://dexscreener.com/") ? url : "",
    priceUsd: num(p.priceUsd), liquidityUsd: num(liq.usd), volume24h: num(volume.h24), fdv: num(p.fdv),
    change: { h1: num(change.h1), h6: num(change.h6), h24: num(change.h24) },
    buys24h: num(tx24.buys), sells24h: num(tx24.sells), createdAt: num(p.pairCreatedAt),
  };
}

export async function searchTokens(q: string): Promise<Candidate[]> {
  const query = q.trim();
  if (ADDRESS.test(query)) return searchAddress(query.toLowerCase());
  const verified = await popularMatches(query);
  const data = await cached(`search:${query.toLowerCase()}`, 60_000, () =>
    getJson(`https://api.dexscreener.com/latest/dex/search?q=${encodeURIComponent(query)}`));
  const pairs = (Array.isArray(obj(data).pairs) ? (obj(data).pairs as unknown[]) : []).map(parsePair).filter((p): p is Pair => !!p);
  const groups = new Map<string, Pair[]>();
  for (const p of pairs) groups.set(`${p.chain}:${p.base}`, [...(groups.get(`${p.chain}:${p.base}`) ?? []), p]);
  const byToken = new Map<string, Candidate>();
  for (const [key, list] of groups) {
    const p = list[0]!;
    byToken.set(key, { chain: p.chain, chainName: chainById(p.chain).name, address: p.base, symbol: p.baseSymbol, name: p.baseName, ...stats(list) });
  }
  const seen = new Set(verified.map((c) => `${c.chain}:${c.address}`));
  const rest = [...byToken.values()].filter((c) => !seen.has(`${c.chain}:${c.address}`))
    .sort((a, b) => (b.liquidityUsd ?? 0) - (a.liquidityUsd ?? 0));
  // Известные монеты сверху и всегда видны; остальные по ликвидности.
  return [...verified.sort((a, b) => (b.liquidityUsd ?? 0) - (a.liquidityUsd ?? 0)), ...rest].slice(0, 20);
}

// По адресу ищем во всех сетях сразу: один и тот же адрес может быть токеном в нескольких.
async function searchAddress(address: string): Promise<Candidate[]> {
  const found = await Promise.allSettled(CHAINS.map(async (chain) => {
    const meta = await tokenMeta(chain, address);
    if (!meta) return null;
    const pairs = await marketPairs(chain, address).catch(() => [] as Pair[]);
    return {
      chain: chain.id, chainName: chain.name, address, symbol: meta.symbol,
      name: pairs[0]?.baseName ?? "", ...stats(pairs), verified: isVerified(chain.id, address),
    } satisfies Candidate;
  }));
  return found.flatMap((r) => (r.status === "fulfilled" && r.value ? [r.value] : []))
    .sort((a, b) => (b.liquidityUsd ?? -1) - (a.liquidityUsd ?? -1));
}

// ---------- рынок ----------
// Все пулы токена (до 30), в том числе где он стоит второй монетой: так устроены пулы USDC, WETH и других крупных.
// Такие пулы разворачиваем, чтобы цена, покупки и продажи считались для нашего токена.
async function marketPairs(chain: Chain, token: string): Promise<Pair[]> {
  const data = await cached(`pairs:${chain.id}:${token}`, 60_000, () =>
    getJson(`https://api.dexscreener.com/token-pairs/v1/${DS_CHAIN[chain.id]}/${token}`));
  const out: Pair[] = [];
  for (const p of (Array.isArray(data) ? data : []).map(parsePair)) {
    if (!p || p.chain !== chain.id) continue;
    if (p.base === token) out.push(p);
    else if (p.quote === token) {
      const price = p.priceUsd !== null && p.priceNative ? p.priceUsd / p.priceNative : null;
      out.push({
        ...p, base: p.quote, baseSymbol: p.quoteSymbol, baseName: p.quoteName, quote: p.base, quoteSymbol: p.baseSymbol,
        quoteName: p.baseName, priceUsd: price, priceNative: p.priceNative ? 1 / p.priceNative : null, fdv: null,
        change: { h1: null, h6: null, h24: null }, buys24h: p.sells24h, sells24h: p.buys24h,
      });
    }
  }
  return out.sort((a, b) => (b.liquidityUsd ?? 0) - (a.liquidityUsd ?? 0));
}

export type Market = {
  priceUsd: number | null; change: Pair["change"]; liquidityUsd: number; volume24h: number;
  buys24h: number; sells24h: number; fdv: number | null; firstPoolAt: number | null; pools: number; dex: string; url: string;
};

function summarize(pairs: Pair[]): Market | null {
  const main = pairs[0];
  if (!main) return null;
  const own = pairs.find((p) => p.change.h24 !== null) ?? main;
  const sum = (f: (p: Pair) => number | null) => pairs.reduce((s, p) => s + (f(p) ?? 0), 0);
  const created = pairs.map((p) => p.createdAt).filter((x): x is number => x !== null);
  return {
    priceUsd: main.priceUsd ?? own.priceUsd, change: own.change, liquidityUsd: sum((p) => p.liquidityUsd), volume24h: sum((p) => p.volume24h),
    buys24h: sum((p) => p.buys24h), sells24h: sum((p) => p.sells24h), fdv: own.fdv,
    firstPoolAt: created.length ? Math.min(...created) : null, pools: pairs.length, dex: main.dex, url: main.url,
  };
}

// ---------- контракт ----------
export type Contract = {
  honeypot: boolean | null; cannotSellAll: boolean | null; buyTax: number | null; sellTax: number | null;
  mintable: boolean | null; ownerCanChangeBalance: boolean | null; hiddenOwner: boolean | null; canTakeBackOwnership: boolean | null;
  pausable: boolean | null; blacklist: boolean | null; openSource: boolean | null; proxy: boolean | null;
  owner: "none" | "present" | "unknown"; ownerRenounced: boolean; holders: number | null; top10Pct: number | null;
  poolPct: number | null; onCex: string[];
};

async function contractCheck(chain: Chain, token: string): Promise<Contract | null> {
  const data = await cached(`gp:${chain.id}:${token}`, 10 * 60_000, () =>
    getJson(`https://api.gopluslabs.io/api/v1/token_security/${GP_CHAIN[chain.id]}?contract_addresses=${token}`));
  const r = obj(obj(obj(data).result)[token]);
  if (!Object.keys(r).length) return null;
  const flag = (k: string) => (r[k] === "1" ? true : r[k] === "0" ? false : null);
  const pct = (k: string) => { const n = num(r[k]); return n === null ? null : n * 100; };
  // Доля десяти крупнейших держателей без контрактов (пулы, мосты). Биржи остаются: GoPlus их не всегда помечает.
  const holders = Array.isArray(r.holders) ? (r.holders as unknown[]).map(obj) : [];
  const people = holders.filter((h) => h.is_contract !== 1 && h.is_contract !== "1").slice(0, 10);
  const top10 = people.length ? people.reduce((s, h) => s + (num(h.percent) ?? 0), 0) * 100 : null;
  const cex = obj(r.is_in_cex);
  // Нет владельца — некому ставить паузу, чёрный список или выпускать новые токены через права владельца.
  const owner = str(r.owner_address, 42).toLowerCase();
  const ownerRenounced = /^0x0{40}$/.test(owner) || owner === "0x000000000000000000000000000000000000dead";
  const ownerState = ownerRenounced ? "none" : ADDRESS.test(owner) ? "present" : "unknown";
  // Самый крупный держатель-контракт: обычно это пул, где лежит почти весь выпуск у новых монет.
  const topContract = holders.find((h) => h.is_contract === 1 || h.is_contract === "1");
  const poolPct = topContract ? (num(topContract.percent) ?? 0) * 100 : null;
  return {
    honeypot: flag("is_honeypot"), cannotSellAll: flag("cannot_sell_all"), buyTax: pct("buy_tax"), sellTax: pct("sell_tax"),
    mintable: flag("is_mintable"), ownerCanChangeBalance: flag("owner_change_balance"), hiddenOwner: flag("hidden_owner"),
    canTakeBackOwnership: flag("can_take_back_ownership"), pausable: flag("transfer_pausable"), blacklist: flag("is_blacklisted"),
    openSource: flag("is_open_source"), proxy: flag("is_proxy"), owner: ownerState, ownerRenounced, poolPct, holders: num(r.holder_count), top10Pct: top10,
    onCex: Array.isArray(cex.cex_list) ? (cex.cex_list as unknown[]).map((x) => str(x, 30)).filter(Boolean).slice(0, 8) : [],
  };
}

// ---------- кошельки ----------
export type WalletFact = {
  name: string; address: string; source: "yours" | "explore"; held: number | null;
  boughtUsd: number; soldUsd: number; buys: number; sells: number; lastTs: number | null;
};

async function walletFacts(chain: Chain, token: string, decimals: number, userId: number): Promise<WalletFact[]> {
  const mine = walletsOf(userId).map((w) => ({ ...w, source: "yours" as const }));
  const have = new Set(mine.map((w) => w.address));
  const explore = CURATED.filter((c) => !have.has(c.address))
    .map((c) => ({ address: c.address, name: c.name, added_at: 0, source: "explore" as const }));
  const list = [...mine, ...explore];
  let balances: (string | null)[];
  try {
    balances = list.length ? await rpc(chain, list.map((w) =>
      ["eth_call", [{ to: token, data: `0x70a08231${pad(w.address).slice(2)}` }, "latest"]] as [string, unknown[]]), true) : [];
  } catch {
    balances = list.map(() => null);
  }
  const id = token === chain.wrapped ? "native" : token;
  // Сделки за 30 дней; для своих кошельков — только с момента добавления, как в ленте.
  const q = db.prepare(`
    SELECT TOTAL(CASE WHEN dir = 'in' THEN usd END) AS bu, TOTAL(CASE WHEN dir = 'out' THEN usd END) AS su,
           SUM(dir = 'in') AS buys, SUM(dir = 'out') AS sells, MAX(ts) AS last FROM (
      SELECT CASE WHEN side = 'sell' THEN 'out' ELSE 'in' END AS dir, usd, ts FROM trades
        WHERE chain = @chain AND wallet = @wallet AND token = @token AND ts >= @since
      UNION ALL
      SELECT CASE WHEN side = 'sell' THEN 'in' ELSE 'out' END, usd, ts FROM trades
        WHERE chain = @chain AND wallet = @wallet AND quote_token = @token AND ts >= @since)`);
  const since30 = Date.now() - 30 * DAY;
  const out: WalletFact[] = [];
  list.forEach((w, i) => {
    const raw = balances[i];
    const held = raw && raw !== "0x" ? Number(BigInt(raw)) / 10 ** decimals : null;
    const t = q.get({ chain: chain.id, wallet: w.address, token: id, since: Math.max(since30, w.added_at - 60_000) }) as
      { bu: number; su: number; buys: number | null; sells: number | null; last: number | null };
    if (!held && !t.buys && !t.sells) return;
    out.push({
      name: w.name, address: w.address, source: w.source, held,
      boughtUsd: t.bu, soldUsd: t.su, buys: t.buys ?? 0, sells: t.sells ?? 0, lastTs: t.last,
    });
  });
  return out;
}

// ---------- что происходит в блокчейне (GeckoTerminal) ----------
// Бесплатно и без ключа, около 30 запросов в минуту, поэтому всё кэшируем.
const GT_NET: Record<Chain["id"], string> = { eth: "eth", base: "base", arb: "arbitrum" };
// Бесплатный лимит GeckoTerminal — около 30 запросов в минуту на весь сайт. Держим запас (24 в минуту),
// а после ответа 429 минуту не обращаемся вовсе: иначе лимит не восстановится.
let gtCalls: number[] = [];
let gtPauseUntil = 0;
export class Busy extends Error {}
async function gtFetch(path: string): Promise<unknown> {
  const now = Date.now();
  gtCalls = gtCalls.filter((t) => now - t < 60_000);
  if (now < gtPauseUntil || gtCalls.length >= 24) throw new Busy("GeckoTerminal limit");
  gtCalls.push(now);
  try {
    return await getJson(`https://api.geckoterminal.com/api/v2${path}`);
  } catch (e) {
    if ((e as Error).message === "HTTP 429") gtPauseUntil = Date.now() + 60_000;
    throw e;
  }
}
const gt = (path: string, ttl: number) => cached(`gt:${path}`, ttl, () => gtFetch(path));

export type BigTrade = {
  ts: number; side: "buy" | "sell"; usd: number; amount: number; wallet: string; tx: string;
  walletName: string | null; following: boolean;
};
export type Activity = {
  buyers24h: number; sellers24h: number; volume1h: number; volume24h: number;
  bigOver: number; bigTrades: BigTrade[]; bigBuyUsd: number; bigSellUsd: number; bigBuys: number; bigSells: number;
  botTrades: number; // сделки кошельков, которые за сутки и покупали, и продавали: в суммы выше не входят
};

type GtPool = { address: string; flip: boolean; reserve: number; buyers: number; sellers: number; v1: number; v24: number };
// Пулы токена по GeckoTerminal, самый крупный первым. Ответ кэшируется: его же берут активность и график цены.
async function gtPools(chain: Chain, token: string): Promise<GtPool[]> {
  const net = GT_NET[chain.id];
  const data = await gt(`/networks/${net}/tokens/${token}/pools?page=1`, 3 * 60_000);
  const self = `${net}_${token}`;
  const pools: GtPool[] = [];
  for (const raw of Array.isArray(obj(data).data) ? (obj(data).data as unknown[]) : []) {
    const p = obj(raw), at = obj(p.attributes), rel = obj(p.relationships);
    const base = str(obj(obj(rel.base_token).data).id, 80), quote = str(obj(obj(rel.quote_token).data).id, 80);
    if (base !== self && quote !== self) continue;
    const address = str(at.address, 42).toLowerCase();
    if (!ADDRESS.test(address)) continue;
    const t24 = obj(obj(at.transactions).h24), vol = obj(at.volume_usd);
    const flip = base !== self; // токен стоит второй монетой: покупка пула — это продажа нашего токена
    const buyers = num(t24.buyers) ?? 0, sellers = num(t24.sellers) ?? 0;
    pools.push({
      address, flip, reserve: num(at.reserve_in_usd) ?? 0,
      buyers: flip ? sellers : buyers, sellers: flip ? buyers : sellers, v1: num(vol.h1) ?? 0, v24: num(vol.h24) ?? 0,
    });
  }
  return pools.sort((a, b) => b.reserve - a.reserve);
}

async function activity(chain: Chain, token: string, volume24hHint: number): Promise<Activity | null> {
  const net = GT_NET[chain.id];
  const pools = await gtPools(chain, token);
  if (!pools.length) return null;
  const volume24h = pools.reduce((s, p) => s + p.v24, 0) || volume24hHint;
  // «Крупная» сделка зависит от монеты: 0,5% суточного объёма, но не меньше $1 000 и не больше $100 000.
  const bigOver = Math.round(Math.min(100_000, Math.max(1_000, volume24h * 0.005)));
  const trades: BigTrade[] = [];
  // Сделки берём из самого крупного пула: там большая часть объёма, а лимит запросов не резиновый.
  for (const p of pools.slice(0, 1)) {
    const t = await gt(`/networks/${net}/pools/${p.address}/trades?trade_volume_in_usd_greater_than=${bigOver}`, 3 * 60_000).catch(() => null);
    for (const raw of Array.isArray(obj(t).data) ? (obj(t).data as unknown[]) : []) {
      const at = obj(obj(raw).attributes);
      const kind = at.kind === "buy" ? "buy" : at.kind === "sell" ? "sell" : null;
      const wallet = str(at.tx_from_address, 42).toLowerCase(), tx = str(at.tx_hash, 66).toLowerCase();
      const ts = Date.parse(str(at.block_timestamp, 30)), value = num(at.volume_in_usd);
      if (!kind || !ADDRESS.test(wallet) || !/^0x[0-9a-f]{64}$/.test(tx) || !Number.isFinite(ts) || value === null) continue;
      const side = p.flip ? (kind === "buy" ? "sell" : "buy") : kind;
      // сколько нашего токена: при покупке он «to», при продаже «from» (для перевёрнутого пула наоборот)
      const amount = num(side === (p.flip ? "sell" : "buy") ? at.to_token_amount : at.from_token_amount) ?? 0;
      trades.push({ ts, side, usd: value, amount, wallet, tx, walletName: null, following: false });
    }
  }
  const day = Date.now() - DAY;
  const recent = trades.filter((t) => t.ts >= day).sort((a, b) => b.usd - a.usd);
  // Кошелёк, крупно торговавший в обе стороны, — обычно бот или маркет-мейкер. О направлении рынка он ничего не говорит.
  const sides = new Map<string, Set<string>>();
  for (const t of recent) sides.set(t.wallet, (sides.get(t.wallet) ?? new Set()).add(t.side));
  const directional = recent.filter((t) => sides.get(t.wallet)!.size === 1);
  const sum = (s: "buy" | "sell") => directional.filter((t) => t.side === s).reduce((x, t) => x + t.usd, 0);
  return {
    buyers24h: pools.reduce((s, p) => s + p.buyers, 0), sellers24h: pools.reduce((s, p) => s + p.sellers, 0),
    volume1h: pools.reduce((s, p) => s + p.v1, 0), volume24h, bigOver,
    bigTrades: recent.slice(0, 15), bigBuyUsd: sum("buy"), bigSellUsd: sum("sell"),
    bigBuys: directional.filter((t) => t.side === "buy").length, bigSells: directional.filter((t) => t.side === "sell").length,
    botTrades: recent.length - directional.length,
  };
}

// ---------- шире рынка: CoinGecko, свечи, фьючерсы, настроение рынка ----------
// История цены: дневные свечи самого крупного пула (GeckoTerminal) за 90 дней.
export type PriceHistory = { closes: [number, number][]; change7d: number | null; change30d: number | null; high90: number; low90: number };
async function priceHistory(chain: Chain, token: string): Promise<PriceHistory | null> {
  const top = (await gtPools(chain, token))[0];
  if (!top) return null;
  const data = await gt(`/networks/${GT_NET[chain.id]}/pools/${top.address}/ohlcv/day?limit=90&currency=usd&token=${top.flip ? "quote" : "base"}`, 30 * 60_000);
  const list = obj(obj(obj(data).data).attributes).ohlcv_list;
  const closes: [number, number][] = [];
  for (const row of Array.isArray(list) ? list : []) {
    if (!Array.isArray(row)) continue;
    const ts = num(row[0]), close = num(row[4]);
    if (ts !== null && close !== null && close > 0) closes.push([ts * 1000, close]);
  }
  if (closes.length < 2) return null;
  closes.sort((a, b) => a[0] - b[0]);
  const last = closes[closes.length - 1]![1];
  const ago = (days: number) => {
    const at = closes[closes.length - 1]![0] - days * DAY;
    const p = closes.find(([t]) => t >= at);
    return p && p[0] - at < 2 * DAY ? (last / p[1] - 1) * 100 : null;
  };
  const prices = closes.map(([, c]) => c);
  return { closes, change7d: ago(7), change30d: ago(30), high90: Math.max(...prices), low90: Math.min(...prices) };
}

// CoinGecko: место в рейтинге, капитализация, исторический максимум, сколько монет уже в обороте.
// Бесплатный доступ без ключа — несколько запросов в минуту на весь сайт, поэтому держим строгий лимит и долгий кэш.
const CG_PLATFORM: Record<Chain["id"], string> = { eth: "ethereum", base: "base", arb: "arbitrum-one" };
let cgCalls: number[] = [];
let cgPauseUntil = 0;
async function cgFetch(path: string): Promise<unknown> {
  const now = Date.now();
  cgCalls = cgCalls.filter((t) => now - t < 60_000);
  if (now < cgPauseUntil || cgCalls.length >= 8) throw new Busy("CoinGecko limit");
  cgCalls.push(now);
  try {
    return await getJson(`https://api.coingecko.com/api/v3${path}`);
  } catch (e) {
    if ((e as Error).message === "HTTP 429") cgPauseUntil = Date.now() + 90_000;
    if ((e as Error).message === "HTTP 404") return null; // монеты нет в CoinGecko
    throw e;
  }
}
export type Profile = {
  id: string; symbol: string; rank: number | null; marketCap: number | null; fdv: number | null;
  ath: number | null; athDate: number | null; fromAth: number | null;
  circulating: number | null; total: number | null; max: number | null;
  change7d: number | null; change30d: number | null; change1y: number | null; watchers: number | null; url: string;
};
async function profile(chain: Chain, token: string): Promise<Profile | null> {
  const d = obj(await cached(`cg:${chain.id}:${token}`, 30 * 60_000, () =>
    cgFetch(`/coins/${CG_PLATFORM[chain.id]}/contract/${token}?localization=false&tickers=false&community_data=false&developer_data=false&sparkline=false`)));
  const id = str(d.id, 80);
  if (!/^[a-z0-9-]+$/.test(id)) return null;
  const m = obj(d.market_data), usdOf = (v: unknown) => num(obj(v).usd);
  const athDate = Date.parse(str(obj(m.ath_date).usd, 40));
  return {
    id, symbol: str(d.symbol, 20).toUpperCase(), rank: num(d.market_cap_rank), marketCap: usdOf(m.market_cap) || null,
    fdv: usdOf(m.fully_diluted_valuation) || null, ath: usdOf(m.ath), athDate: Number.isFinite(athDate) ? athDate : null,
    fromAth: num(obj(m.ath_change_percentage).usd), circulating: num(m.circulating_supply), total: num(m.total_supply), max: num(m.max_supply),
    change7d: num(m.price_change_percentage_7d), change30d: num(m.price_change_percentage_30d), change1y: num(m.price_change_percentage_1y),
    watchers: num(d.watchlist_portfolio_users), url: `https://www.coingecko.com/en/coins/${id}`,
  };
}

// Фьючерсы Hyperliquid: ставка финансирования и открытый интерес. Есть только у крупных монет.
export type Perp = { coin: string; fundingApr: number; openInterestUsd: number; volume24hUsd: number; url: string };
const hlData = () => cached("hl:ctx", 2 * 60_000, async () => {
  const res = await fetch("https://api.hyperliquid.xyz/info", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "metaAndAssetCtxs" }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json() as Promise<unknown>;
});
async function perp(symbol: string): Promise<Perp | null> {
  const data = await hlData();
  if (!Array.isArray(data) || data.length < 2) return null;
  const universe = obj(data[0]).universe, ctxs = data[1];
  if (!Array.isArray(universe) || !Array.isArray(ctxs)) return null;
  const s = symbol.toUpperCase();
  const base = s === "WETH" ? "ETH" : s === "WBTC" || s === "CBBTC" ? "BTC" : s;
  // Мелкие монеты Hyperliquid торгует пачками по 1000 штук: PEPE там называется kPEPE.
  for (const name of [base, `k${base}`]) {
    const i = universe.findIndex((u) => obj(u).name === name);
    if (i < 0) continue;
    const c = obj(ctxs[i]);
    const funding = num(c.funding), oi = num(c.openInterest), px = num(c.markPx), vol = num(c.dayNtlVlm);
    if (funding === null || oi === null || px === null) return null;
    return { coin: name, fundingApr: funding * 24 * 365 * 100, openInterestUsd: oi * px, volume24hUsd: vol ?? 0, url: `https://app.hyperliquid.xyz/trade/${name}` };
  }
  return null;
}

// Индекс страха и жадности (alternative.me): настроение всего крипторынка, не одной монеты.
export type Mood = { value: number; label: string; weekAgo: number | null };
async function mood(): Promise<Mood | null> {
  const d = obj(await cached("fng", 60 * 60_000, () => getJson("https://api.alternative.me/fng/?limit=8")));
  const list = Array.isArray(d.data) ? (d.data as unknown[]).map(obj) : [];
  const now = num(list[0]?.value);
  if (now === null) return null;
  return { value: now, label: str(list[0]!.value_classification, 30), weekAgo: num(list[7]?.value) };
}

// ---------- о проекте (GeckoTerminal) ----------
export type About = {
  description: string; categories: string[]; website: string; twitter: string; telegram: string; discord: string;
  holders: { count: number | null; top10: number | null; r11to30: number | null; r31to50: number | null; rest: number | null } | null;
};

const safeUrl = (v: unknown) => {
  const u = str(v, 200);
  try { return new URL(u).protocol === "https:" ? u : ""; } catch { return ""; }
};
const handle = (v: unknown) => { const h = str(v, 40).replace(/^@/, ""); return /^[A-Za-z0-9_]{1,40}$/.test(h) ? h : ""; };

async function about(chain: Chain, token: string): Promise<About | null> {
  const data = await gt(`/networks/${GT_NET[chain.id]}/tokens/${token}/info`, 6 * 3_600_000);
  const a = obj(obj(obj(data).data).attributes);
  if (!Object.keys(a).length) return null;
  const h = obj(a.holders), d = obj(h.distribution_percentage);
  const websites = Array.isArray(a.websites) ? (a.websites as unknown[]).map(safeUrl).filter(Boolean) : [];
  const tw = handle(a.twitter_handle), tg = handle(a.telegram_handle);
  return {
    // Описание пишет сам проект: показываем как простой текст, коротко.
    description: str(a.description, 2000).replace(/\s+/g, " ").slice(0, 400),
    categories: Array.isArray(a.categories) ? (a.categories as unknown[]).map((x) => str(x, 30)).filter(Boolean).slice(0, 5) : [],
    website: websites[0] ?? "", twitter: tw ? `https://x.com/${tw}` : "", telegram: tg ? `https://t.me/${tg}` : "",
    discord: safeUrl(a.discord_url),
    holders: Object.keys(h).length ? {
      count: num(h.count), top10: num(d.top_10), r11to30: num(d["11_30"]), r31to50: num(d["31_50"]), rest: num(d.rest),
    } : null,
  };
}

// ---------- новости ----------
// Заголовки из открытых RSS-лент изданий. Показываем заголовок, источник и ссылку, текст статей не копируем.
const FEEDS = [
  { source: "Cointelegraph", url: "https://cointelegraph.com/rss", host: "cointelegraph.com" },
  { source: "Decrypt", url: "https://decrypt.co/feed", host: "decrypt.co" },
  { source: "The Block", url: "https://www.theblock.co/rss.xml", host: "www.theblock.co" },
];
export type News = { title: string; url: string; source: string; ts: number };

const unescape = (s: string) => s.replace(/<!\[CDATA\[|\]\]>/g, "").replace(/<[^>]*>/g, "")
  .replace(/&#0?39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").trim();

async function feed(f: (typeof FEEDS)[number]): Promise<News[]> {
  return cached(`rss:${f.url}`, 15 * 60_000, async () => {
    const res = await fetch(f.url, { headers: { "user-agent": "ChainFollow/1.0 (+https://chainfollow.com)" }, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const xml = (await res.text()).slice(0, 2_000_000);
    const items: News[] = [];
    for (const m of xml.matchAll(/<item\b[\s\S]*?<\/item>/g)) {
      const tag = (t: string) => unescape(m[0].match(new RegExp(`<${t}\\b[^>]*>([\\s\\S]*?)</${t}>`))?.[1] ?? "");
      const title = tag("title").slice(0, 200), url = tag("link"), ts = Date.parse(tag("pubDate"));
      let ok = false;
      try { const u = new URL(url); ok = u.protocol === "https:" && u.hostname === f.host; } catch { /* битая ссылка */ }
      if (title && ok && Number.isFinite(ts)) items.push({ title, url, source: f.source, ts });
    }
    return items;
  });
}

// Для известных монет ищем по привычным словам: «WETH» в новостях не пишут, пишут «Ethereum».
const NEWS_WORDS: Record<string, string[]> = {
  WETH: ["Ethereum", "Ether", "ETH"], WBTC: ["Bitcoin", "BTC"], CBBTC: ["Bitcoin", "BTC"],
  USDC: ["USDC", "Circle"], USDT: ["Tether", "USDT"], DAI: ["DAI", "MakerDAO", "Sky"],
};
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export async function newsFor(name: string, symbol: string): Promise<News[]> {
  const sym = symbol.toUpperCase();
  const words = NEWS_WORDS[sym] ?? [name.replace(/\b(token|coin)\b/gi, "").trim(), symbol].filter((w) => w.length >= 3);
  if (!words.length) return [];
  // Тикер — только целым словом и с учётом регистра (иначе «ONE» найдётся в каждой статье), имя — без учёта регистра.
  const tests = words.map((w) => (w === w.toUpperCase() ? new RegExp(`(^|[^A-Za-z0-9$])\\$?${escapeRe(w)}([^A-Za-z0-9]|$)`)
    : new RegExp(`\\b${escapeRe(w)}\\b`, "i")));
  const all = (await Promise.allSettled(FEEDS.map(feed))).flatMap((r) => (r.status === "fulfilled" ? r.value : []));
  const since = Date.now() - 7 * DAY;
  return all.filter((n) => n.ts >= since && tests.some((t) => t.test(n.title))).sort((a, b) => b.ts - a.ts).slice(0, 6);
}

// ---------- факты ----------
const usd = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;
const shortAddr = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

type Add = (stance: Stance, source: Fact["source"], title: string, detail: string) => void;
function activityFacts(add: Add, buying: boolean, a: Activity) {
  // Крупные сделки: куда тянут деньги покрупнее
  const bigTotal = a.bigBuyUsd + a.bigSellUsd;
  if (a.bigBuys + a.bigSells >= 3 && bigTotal > 0) {
    const share = a.bigBuyUsd / bigTotal;
    if (share >= 0.6 || share <= 0.4) {
      const buyingSide = share >= 0.6;
      add(buyingSide === buying ? "for" : "against", "market",
        buyingSide ? `Big money is buying: ${usd(a.bigBuyUsd)} vs ${usd(a.bigSellUsd)} sold` : `Big money is selling: ${usd(a.bigSellUsd)} vs ${usd(a.bigBuyUsd)} bought`,
        `Trades over ${usd(a.bigOver)} in the last 24 h: ${a.bigBuys} buys, ${a.bigSells} sells` +
        (a.botTrades ? `, not counting ${a.botTrades} by wallets that both bought and sold.` : "."));
    }
  }
  // Один кошелёк несколько раз в одну сторону — заметное накопление или выход
  const byWallet = new Map<string, { side: "buy" | "sell"; n: number; usd: number; mixed: boolean }>();
  for (const t of a.bigTrades) {
    const w = byWallet.get(t.wallet);
    if (!w) byWallet.set(t.wallet, { side: t.side, n: 1, usd: t.usd, mixed: false });
    else { w.n++; w.usd += t.usd; if (w.side !== t.side) w.mixed = true; }
  }
  const repeat = [...byWallet.entries()].filter(([, w]) => w.n >= 2 && !w.mixed).sort((x, y) => y[1].usd - x[1].usd)[0];
  if (repeat) {
    const [addr, w] = repeat;
    add(w.side === "buy" === buying ? "for" : "against", "wallets",
      `One wallet ${w.side === "buy" ? "bought" : "sold"} ${w.n} times: ${usd(w.usd)}`,
      `${shortAddr(addr)} made ${w.n} big ${w.side === "buy" ? "buys" : "sells"} in 24 h. You can follow it from the list below.`);
  }
  // Люди, а не число сделок: один бот может сделать сотню сделок
  const people = a.buyers24h + a.sellers24h;
  if (people >= 30) {
    const share = a.buyers24h / people;
    if (share >= 0.57 || share <= 0.43) {
      const moreBuyers = share >= 0.57;
      add(moreBuyers === buying ? "for" : "against", "market",
        moreBuyers ? `More people buying: ${a.buyers24h} buyers vs ${a.sellers24h} sellers` : `More people selling: ${a.sellers24h} sellers vs ${a.buyers24h} buyers`,
        "Unique wallets in the last 24 h, across the main pools. One bot counts once.");
    }
  }
  // Всплеск: последний час сильно активнее обычного
  if (a.volume24h >= 10_000 && a.volume1h > 0) {
    const x = (a.volume1h * 24) / a.volume24h;
    if (x >= 3) add("unknown", "market", `Trading is heating up: last hour ${x.toFixed(1)}× the usual`,
      "Something is happening right now. Check the news and big trades before acting.");
  }
}


const pc = (n: number) => `${n > 0 ? "+" : ""}${n.toFixed(1)}%`;

export type NameCheck = { famous: string | null; bigger: { liquidityUsd: number; address: string } | null };

// Монеты с именами BTC, ETH, USDC и т. п. на этих сетях почти всегда подделки: настоящие известны по адресу.
const FAMOUS = new Set(["BTC", "ETH", "USDC", "USDT", "DAI", "WETH", "WBTC", "CBBTC", "SOL", "BNB", "XRP", "USDE", "TRX", "DOGE"]);

async function nameCheck(chain: Chain, token: string, symbol: string, liquidityUsd: number): Promise<NameCheck> {
  const sym = symbol.toUpperCase();
  const real = token === chain.wrapped || Boolean(chain.known[token]);
  const famous = FAMOUS.has(sym) && !real ? sym : null;
  let bigger: NameCheck["bigger"] = null;
  if (!real && sym.length >= 2) {
    // Другая монета с тем же тикером в той же сети и с ликвидностью в 10 раз больше — частый признак копии.
    const same = (await searchTokens(symbol).catch(() => [] as Candidate[]))
      .filter((x) => x.chain === chain.id && x.address !== token && x.symbol.toUpperCase() === sym);
    const top = same.sort((a, b) => (b.liquidityUsd ?? 0) - (a.liquidityUsd ?? 0))[0];
    if (top?.liquidityUsd && top.liquidityUsd >= Math.max(10 * liquidityUsd, 100_000)) bigger = { liquidityUsd: top.liquidityUsd, address: top.address };
  }
  return { famous, bigger };
}

export function buildFacts(side: Side, m: Market | null, c: Contract | null, w: WalletFact[], walletCount: number,
  names: NameCheck = { famous: null, bigger: null }, symbol = "", a: Activity | null = null, x: Wider = {}): Fact[] {
  const facts: Fact[] = [];
  const add = (stance: Stance, source: Fact["source"], title: string, detail: string) => facts.push({ stance, source, title, detail });
  const buying = side === "buy";
  // «Риск у монеты»: при покупке это против идеи, при продаже — довод выйти.
  const risk = (title: string, detail: string) => add(buying ? "against" : "for", "contract", title, detail);

  // имя
  if (names.famous) {
    add(buying ? "against" : "unknown", "contract", `Uses the name ${names.famous} but is not the real one`,
      `The real ${names.famous} on this network has a different address. Tokens like this often imitate famous names.`);
  }
  if (names.bigger) {
    add(buying ? "against" : "unknown", "contract", `Another ${symbol} has far more liquidity`,
      `A token with the same ticker on this network has ${usd(names.bigger.liquidityUsd)} of liquidity (${names.bigger.address.slice(0, 6)}…${names.bigger.address.slice(-4)}). Make sure this is the one you mean.`);
  }

  // контракт
  if (!c) {
    add("unknown", "contract", "Contract check unavailable", "We could not get a security scan of this contract.");
  } else {
    if (c.honeypot) add("against", "contract", "Looks like a honeypot", "The scan says the token may not be sellable after you buy it.");
    if (c.cannotSellAll) add("against", "contract", "You cannot sell all at once", "The contract blocks selling the whole balance.");
    if (c.sellTax !== null && c.sellTax >= 5) add("against", "contract", `Sell tax ${c.sellTax.toFixed(1)}%`, "Every sale loses this share to the contract.");
    if (buying && c.buyTax !== null && c.buyTax >= 5) add("against", "contract", `Buy tax ${c.buyTax.toFixed(1)}%`, "Every purchase loses this share to the contract.");
    // Эти права есть только у владельца: если он отказался от контракта, они не работают.
    const owned = !c.ownerRenounced || c.hiddenOwner || c.canTakeBackOwnership;
    if (c.ownerCanChangeBalance && owned) risk("Owner can change balances", "The contract lets its owner edit what holders have.");
    if (c.mintable && owned) risk("New tokens can be minted", "Supply can grow, which can dilute holders.");
    if (c.hiddenOwner || c.canTakeBackOwnership) risk("Hidden or recoverable owner", "Control of the contract may not be what it looks like.");
    if (c.pausable && owned) risk("Transfers can be paused", "The owner can stop transfers, including sales.");
    if (c.blacklist && owned) risk("Owner can blacklist addresses", "A blacklisted address cannot move its tokens.");
    if (c.proxy) risk("Upgradeable contract", "The code sits behind a proxy and can be replaced later.");
    if (c.openSource === false) risk("Source code is not verified", "Nobody can read what the contract really does.");
    if (c.holders !== null && c.holders < 100) {
      add(buying ? "against" : "unknown", "contract", `Only ${c.holders} holder${c.holders === 1 ? "" : "s"}`,
        "Very few people own it. Price and liquidity can disappear fast.");
    }
    if (c.poolPct !== null && c.poolPct >= 90) {
      add("unknown", "contract", `${c.poolPct.toFixed(0)}% of supply sits in one contract`,
        "Usually the trading pool. Almost nobody holds the token outside it yet.");
    }
    // Неизвестный владелец важен только если у контракта есть права владельца.
    if (c.owner === "unknown" && (c.mintable || c.pausable || c.blacklist || c.ownerCanChangeBalance)) {
      add("unknown", "contract", "Owner unknown", "The contract has owner rights, but the scan did not tell who holds them.");
    }
    if (c.top10Pct !== null && c.top10Pct >= 50) {
      risk(`Top 10 holders own ${c.top10Pct.toFixed(0)}%`, "A few addresses can move the price. Some of them may be exchanges.");
    }
  }
  // Очевидное («есть на Binance», «глубокая ликвидность», «контракт чистый») в факты не пишем:
  // это видно в таблицах ниже. Факты — только то, что может поменять решение.

  // рынок
  if (!m) {
    add("unknown", "market", "No market data", "We found no trading pools for this token on DexScreener.");
  } else {
    if (m.liquidityUsd < 50_000) {
      add("against", "market", `Thin liquidity: ${usd(m.liquidityUsd)}`, "Large orders move the price a lot; getting in and out costs more.");
    }
    if (m.volume24h < 10_000) add("against", "market", `Little trading: ${usd(m.volume24h)} in 24 h`, "Few people trade it, so prices are less reliable.");
    if (m.firstPoolAt && Date.now() - m.firstPoolAt < 7 * DAY) {
      const hours = Math.max(1, Math.round((Date.now() - m.firstPoolAt) / 3_600_000));
      const age = hours < 48 ? `${hours} hour${hours === 1 ? "" : "s"}` : `${Math.round(hours / 24)} days`;
      add(buying ? "against" : "unknown", "market", `New token: first pool ${age} ago`,
        "Young tokens have no history and fail more often.");
    }
    const ch = m.change.h24;
    if (ch !== null && Math.abs(ch) >= 50) {
      // Очень резкое движение нельзя честно записать ни за, ни против: такие движения часто разворачиваются.
      add("unknown", "market", `Price ${pc(ch)} in 24 h`, "A move this sharp often reverses. It can work for or against you.");
    } else if (ch !== null && Math.abs(ch) >= 5) {
      const withYou = buying ? ch > 0 : ch < 0;
      add(withYou ? "for" : "against", "market", `Price ${pc(ch)} in 24 h`,
        withYou ? "The recent trend goes your way." : "The recent trend goes against your idea.");
    }
    const total = m.buys24h + m.sells24h;
    if (total >= 50 && !a?.buyers24h && !a?.sellers24h) {
      const share = m.buys24h / total;
      if (share >= 0.6 || share <= 0.4) {
        const moreBuys = share >= 0.6;
        add(moreBuys === buying ? "for" : "against", "market",
          moreBuys ? `More buys than sells: ${m.buys24h} vs ${m.sells24h}` : `More sells than buys: ${m.sells24h} vs ${m.buys24h}`,
          "Counted by number of trades in 24 h, not by size.");
      }
    }
  }

  // кошельки
  if (!w.length) {
    add("unknown", "wallets", "No wallet activity",
      walletCount ? "None of the wallets we follow for you traded or hold it." : "Follow wallets to see what they do with this token.");
  } else {
    const bought = w.reduce((s, x) => s + x.boughtUsd, 0), sold = w.reduce((s, x) => s + x.soldUsd, 0);
    const buyers = w.filter((x) => x.buys > x.sells).length, sellers = w.filter((x) => x.sells > x.buys).length;
    const holding = w.filter((x) => (x.held ?? 0) > 0).length;
    if (buyers || sellers) {
      const netIn = bought - sold;
      const accumulating = netIn > 0 || (bought === 0 && sold === 0 && buyers > sellers);
      const title = accumulating
        ? `Followed wallets are buying: ${buyers} bought${bought ? `, net ${usd(netIn)}` : ""}`
        : `Followed wallets are selling: ${sellers} sold${sold ? `, net ${usd(-netIn)}` : ""}`;
      add(accumulating === buying ? "for" : "against", "wallets", title, "Trades in the last 30 days that we saw.");
    }
    if (holding) add("unknown", "wallets", `${holding} followed wallet${holding === 1 ? "" : "s"} hold it`, "Holding alone says little: they may have bought long ago.");
  }

  // ончейн-активность: крупные сделки, люди, всплески
  if (a) activityFacts(add, buying, a);
  widerFacts(add, buying, x);
  return facts;
}

// Факты шире одного дня: месяц цены, расстояние до максимума, монеты вне оборота, фьючерсы.
export type Wider = { profile?: Profile | null; history?: PriceHistory | null; perp?: Perp | null };
function widerFacts(add: Add, buying: boolean, { profile: p, history: h, perp: f }: Wider) {
  const m30 = p?.change30d ?? h?.change30d ?? null;
  if (m30 !== null && Math.abs(m30) >= 100) {
    add("unknown", "market", `Price ${pc(m30)} in 30 days`, "A run this big often cools off. It can work for or against you.");
  } else if (m30 !== null && Math.abs(m30) >= 20) {
    const withYou = buying ? m30 > 0 : m30 < 0;
    add(withYou ? "for" : "against", "market", `Price ${pc(m30)} in 30 days`,
      withYou ? "The monthly trend goes your way." : "The monthly trend goes against your idea.");
  }
  if (p && p.fromAth !== null && p.fromAth <= -70 && p.ath) {
    const when = p.athDate ? new Date(p.athDate).toLocaleDateString("en-US", { month: "short", year: "numeric" }) : "";
    add("unknown", "market", `${Math.round(-p.fromAth)}% below its all-time high`,
      `The peak was $${p.ath.toPrecision(3)}${when ? ` in ${when}` : ""}. Cheap compared with the past does not mean it will go back.`);
  }
  if (p?.marketCap && p.fdv && p.fdv / p.marketCap >= 2) {
    const share = Math.round((p.marketCap / p.fdv) * 100);
    add(buying ? "against" : "unknown", "market", `Only ${share}% of the supply is in circulation`,
      "The rest can be released later. New coins coming to market often push the price down.");
  }
  if (f && Math.abs(f.fundingApr) >= 20 && f.openInterestUsd >= 1_000_000) {
    const longs = f.fundingApr > 0;
    add("unknown", "market", longs ? "Futures traders are heavily long" : "Futures traders are heavily short",
      `On Hyperliquid ${longs ? "longs pay shorts" : "shorts pay longs"} about ${Math.abs(f.fundingApr).toFixed(0)}% a year to hold. ` +
      `Crowded bets sometimes unwind sharply, in either direction.`);
  }
}

// ---------- целиком ----------
export type IdeaCheck = {
  side: Side;
  token: { chain: Chain["id"]; chainName: string; address: string; symbol: string; name: string; explorerUrl: string; dexUrl: string };
  market: Market | null; contract: Contract | null; wallets: WalletFact[]; facts: Fact[]; unavailable: string[]; checkedAt: number;
  activity: Activity | null; about: About | null; news: News[];
  profile: Profile | null; history: PriceHistory | null; perp: Perp | null; mood: Mood | null;
};

export async function checkIdea(userId: number, chainId: string, address: string, side: Side): Promise<IdeaCheck | null> {
  const chain = CHAINS.find((c) => c.id === chainId);
  const token = address.toLowerCase();
  if (!chain || !ADDRESS.test(token)) return null;
  const meta = await tokenMeta(chain, token);
  if (!meta) return null;
  const unavailable: string[] = [];
  const [pairs, contract, wallets] = await Promise.all([
    marketPairs(chain, token).catch(() => (unavailable.push("market data"), null)),
    contractCheck(chain, token).catch(() => (unavailable.push("contract check"), null)),
    walletFacts(chain, token, meta.decimals, userId),
  ]);
  const market = pairs ? summarize(pairs) : null;
  const name = pairs?.[0]?.baseName ?? "";
  const [names, act, info, prof, hist, fng] = await Promise.all([
    nameCheck(chain, token, meta.symbol, market?.liquidityUsd ?? 0),
    activity(chain, token, market?.volume24h ?? 0).catch((e) =>
      (unavailable.push(e instanceof Busy ? "on-chain activity (busy, try again in a minute)" : "on-chain activity"), null)),
    about(chain, token).catch(() => null),
    profile(chain, token).catch(() => null),
    priceHistory(chain, token).catch(() => null),
    mood().catch(() => null),
  ]);
  // Копия известной монеты не получает её новости: иначе заголовки про настоящий биткоин выглядели бы новостями этой монеты.
  const copy = Boolean(names.famous || names.bigger) || (FAMOUS.has(meta.symbol.toUpperCase()) && !isVerified(chain.id, token));
  const [news, fut] = await Promise.all([
    copy ? [] : newsFor(name, meta.symbol).catch(() => [] as News[]),
    // Фьючерсы ищем по тикеру, поэтому только у настоящих монет: известных нам или найденных CoinGecko по этому адресу.
    !copy && (isVerified(chain.id, token) || prof?.symbol === meta.symbol.toUpperCase()) ? perp(meta.symbol).catch(() => null) : null,
  ]);
  // В крупных сделках подписываем знакомые кошельки и отмечаем те, за которыми человек уже следит.
  if (act) {
    const mine = new Map(walletsOf(userId).map((w) => [w.address, w.name]));
    const curated = new Map(CURATED.map((c) => [c.address, c.name]));
    for (const t of act.bigTrades) {
      t.following = mine.has(t.wallet);
      t.walletName = mine.get(t.wallet) ?? curated.get(t.wallet) ?? null;
    }
  }
  return {
    side,
    token: {
      chain: chain.id, chainName: chain.name, address: token, symbol: meta.symbol, name,
      explorerUrl: `${chain.explorer}/token/${token}`, dexUrl: market?.url ?? "",
    },
    market, contract, wallets, unavailable, checkedAt: Date.now(), activity: act, about: info, news,
    profile: prof, history: hist, perp: fut, mood: fng,
    facts: buildFacts(side, market, contract, wallets, walletsOf(userId).length + CURATED.length, names, meta.symbol, act,
      { profile: prof, history: hist, perp: fut }),
  };
}

// ---------- обзор рынка для раздела Explore ----------
export type FuturesRow = { coin: string; price: number; change24h: number | null; fundingApr: number; openInterestUsd: number; volume24hUsd: number; url: string };
export type PoolRow = {
  chain: Chain["id"]; chainName: string; token: string; symbol: string; price: number | null; change1h: number | null; change24h: number | null;
  volume24h: number | null; liquidity: number | null; ageHours: number | null; buys24h: number | null; sells24h: number | null;
};
export type Overview = { mood: Mood | null; futures: FuturesRow[] | null; trending: PoolRow[] | null; fresh: PoolRow[] | null };

async function futuresBoard(): Promise<FuturesRow[] | null> {
  const data = await hlData();
  if (!Array.isArray(data) || data.length < 2) return null;
  const universe = obj(data[0]).universe, ctxs = data[1];
  if (!Array.isArray(universe) || !Array.isArray(ctxs)) return null;
  const rows: FuturesRow[] = [];
  universe.forEach((u, i) => {
    const name = str(obj(u).name, 20), c = obj(ctxs[i]);
    const px = num(c.markPx), prev = num(c.prevDayPx), funding = num(c.funding), oi = num(c.openInterest), vol = num(c.dayNtlVlm);
    if (!name || !/^[A-Za-z0-9]+$/.test(name) || px === null || funding === null || oi === null || vol === null) return;
    rows.push({
      coin: name, price: px, change24h: prev ? ((px - prev) / prev) * 100 : null, fundingApr: funding * 24 * 365 * 100,
      openInterestUsd: oi * px, volume24hUsd: vol, url: `https://app.hyperliquid.xyz/trade/${name}`,
    });
  });
  // Берём только те, где есть деньги: иначе наверху оказываются пустые рынки с огромными процентами.
  return rows.filter((r) => r.volume24hUsd >= 1_000_000 && r.openInterestUsd >= 500_000);
}

function poolRows(data: unknown, chain: Chain): PoolRow[] {
  const list = Array.isArray(obj(data).data) ? (obj(data).data as unknown[]) : [];
  const out: PoolRow[] = [];
  for (const raw of list) {
    const p = obj(raw), a = obj(p.attributes);
    const id = str(obj(obj(obj(p.relationships).base_token).data).id, 120);
    const token = id.split("_")[1]?.toLowerCase() ?? "";
    if (!ADDRESS.test(token)) continue;
    const change = obj(a.price_change_percentage), vol = obj(a.volume_usd), tx = obj(obj(a.transactions).h24);
    const created = Date.parse(str(a.pool_created_at, 40));
    out.push({
      chain: chain.id, chainName: chain.name, token, symbol: str(a.name, 40).split(" / ")[0]!.slice(0, 20),
      price: num(a.base_token_price_usd), change1h: num(change.h1), change24h: num(change.h24), volume24h: num(vol.h24),
      liquidity: num(a.reserve_in_usd), ageHours: Number.isFinite(created) ? Math.max(0, (Date.now() - created) / 3_600_000) : null,
      buys24h: num(tx.buys), sells24h: num(tx.sells),
    });
  }
  return out;
}

async function pools(kind: "trending_pools" | "new_pools"): Promise<PoolRow[] | null> {
  // Три сети — три запроса на всю свежесть кэша: GeckoTerminal лимитирован, поэтому кэш 5 минут.
  const parts = await Promise.all(CHAINS.map(async (chain) => {
    try { return poolRows(await gt(`/networks/${GT_NET[chain.id]}/${kind}?page=1`, 5 * 60_000), chain); } catch { return null; }
  }));
  if (parts.every((p) => p === null)) return null;
  return parts.flatMap((p) => p ?? []);
}

export async function overview(): Promise<Overview> {
  const [m, fut, trending, fresh] = await Promise.all([
    mood().catch(() => null), futuresBoard().catch(() => null), pools("trending_pools"), pools("new_pools"),
  ]);
  const byVolume = (a: PoolRow, b: PoolRow) => (b.volume24h ?? 0) - (a.volume24h ?? 0);
  return {
    mood: m,
    futures: fut,
    // Один токен может сидеть в нескольких пулах: оставляем первый.
    trending: trending && uniqueTokens(trending.filter((r) => (r.liquidity ?? 0) >= 50_000).sort(byVolume)).slice(0, 30),
    // Свежие пулы — самая рискованная часть рынка, поэтому берём только те, где есть хоть какие-то деньги.
    fresh: fresh && uniqueTokens(fresh.filter((r) => (r.liquidity ?? 0) >= 10_000 && (r.volume24h ?? 0) >= 5_000).sort((a, b) => (a.ageHours ?? 1e9) - (b.ageHours ?? 1e9))).slice(0, 30),
  };
}
const uniqueTokens = (rows: PoolRow[]) => rows.filter((r, i) => rows.findIndex((x) => x.chain === r.chain && x.token === r.token) === i);
