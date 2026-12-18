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
};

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
        liquidityUsd: pairs.reduce((sum, x) => sum + (x.liquidityUsd ?? 0), 0), verified: true,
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
  const byToken = new Map<string, Candidate>();
  for (const p of pairs) {
    const key = `${p.chain}:${p.base}`;
    const c = byToken.get(key) ?? {
      chain: p.chain, chainName: chainById(p.chain).name, address: p.base, symbol: p.baseSymbol, name: p.baseName, liquidityUsd: 0,
    };
    c.liquidityUsd = (c.liquidityUsd ?? 0) + (p.liquidityUsd ?? 0);
    byToken.set(key, c);
  }
  const seen = new Set(verified.map((c) => `${c.chain}:${c.address}`));
  const rest = [...byToken.values()].filter((c) => !seen.has(`${c.chain}:${c.address}`))
    .sort((a, b) => (b.liquidityUsd ?? 0) - (a.liquidityUsd ?? 0));
  // Известные монеты сверху и всегда видны; остальные по ликвидности.
  return [...verified.sort((a, b) => (b.liquidityUsd ?? 0) - (a.liquidityUsd ?? 0)), ...rest].slice(0, 12);
}

// По адресу ищем во всех сетях сразу: один и тот же адрес может быть токеном в нескольких.
async function searchAddress(address: string): Promise<Candidate[]> {
  const found = await Promise.allSettled(CHAINS.map(async (chain) => {
    const meta = await tokenMeta(chain, address);
    if (!meta) return null;
    const pairs = await marketPairs(chain, address).catch(() => [] as Pair[]);
    const liquidity = pairs.reduce((s, p) => s + (p.liquidityUsd ?? 0), 0);
    return {
      chain: chain.id, chainName: chain.name, address, symbol: meta.symbol,
      name: pairs[0]?.baseName ?? "", liquidityUsd: pairs.length ? liquidity : null, verified: isVerified(chain.id, address),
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

// ---------- факты ----------
const usd = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;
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
  names: NameCheck = { famous: null, bigger: null }, symbol = ""): Fact[] {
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
    if (c.ownerRenounced && !c.hiddenOwner && !c.canTakeBackOwnership && buying) {
      add("for", "contract", "Contract has no owner", "Ownership is renounced, so nobody can pause, blacklist or mint through owner rights.");
    }
    const clean = (c.holders ?? 0) >= 100 && c.honeypot === false && !(owned && (c.ownerCanChangeBalance || c.mintable)) && !c.hiddenOwner && c.openSource !== false
      && (c.sellTax ?? 0) < 5 && (c.buyTax ?? 0) < 5;
    if (clean && buying) add("for", "contract", "No major contract red flags", "No honeypot, no taxes over 5%, no minting, verified code.");
    if (c.onCex.length) add("for", "contract", "Listed on centralized exchanges", c.onCex.join(", "));
  }

  // рынок
  if (!m) {
    add("unknown", "market", "No market data", "We found no trading pools for this token on DexScreener.");
  } else {
    if (m.liquidityUsd < 50_000) {
      add("against", "market", `Thin liquidity: ${usd(m.liquidityUsd)}`, "Large orders move the price a lot; getting in and out costs more.");
    } else if (m.liquidityUsd >= 1_000_000) {
      add("for", "market", `Deep liquidity: ${usd(m.liquidityUsd)}`, "Orders of normal size barely move the price.");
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
    if (total >= 50) {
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

  add("unknown", "general", "What we cannot see", "Centralized exchange orders, OTC deals and wallets we do not follow. Wallet trades count only since we started watching them.");
  return facts;
}

// ---------- целиком ----------
export type IdeaCheck = {
  side: Side;
  token: { chain: Chain["id"]; chainName: string; address: string; symbol: string; name: string; explorerUrl: string; dexUrl: string };
  market: Market | null; contract: Contract | null; wallets: WalletFact[]; facts: Fact[]; unavailable: string[]; checkedAt: number;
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
  const names = await nameCheck(chain, token, meta.symbol, market?.liquidityUsd ?? 0);
  return {
    side,
    token: {
      chain: chain.id, chainName: chain.name, address: token, symbol: meta.symbol, name: pairs?.[0]?.baseName ?? "",
      explorerUrl: `${chain.explorer}/token/${token}`, dexUrl: market?.url ?? "",
    },
    market, contract, wallets, unavailable, checkedAt: Date.now(),
    facts: buildFacts(side, market, contract, wallets, walletsOf(userId).length + CURATED.length, names, meta.symbol),
  };
}
