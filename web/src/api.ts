export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export async function api<T>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: opts.method ?? "GET",
      headers: opts.body !== undefined ? { "content-type": "application/json" } : undefined,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      credentials: "same-origin",
    });
  } catch {
    throw new ApiError(0, "Cannot reach the server.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, (data as { error?: string }).error ?? "Something went wrong.");
  return data as T;
}

export type Chain = { id: string; name: string; explorer: string };
export type Me = { maxWallets: number; bot: string | null; chains: Chain[]; ai: boolean };
export type Wallet = { address: string; name: string; added_at: number; trades: number; lastTs: number | null };
export type Trade = {
  id: number; chain: string; tx: string; wallet: string; walletName: string; side: "buy" | "sell" | "swap";
  token: string; symbol: string; amount: number; quoteToken: string; quoteSymbol: string; quoteAmount: number;
  usd: number | null; ts: number;
};
export type Holder = { name: string; address: string; held: number | null; bought: number; sold: number; boughtUsd: number; soldUsd: number };
export type TokenFact = {
  chain: string; chainName: string; symbol: string; token: string; explorerUrl: string;
  holders: Holder[]; quiet: number; unknown: number;
};
export type TokenLookup = { found: TokenFact[]; unavailable: string[]; wallets: number };
export type ExploreTrade = Omit<Trade, "wallet" | "walletName" | "id">;
export type ExploreWallet = {
  address: string; name: string; note: string; following: boolean;
  trades30d: number; lastTs: number | null; recent: ExploreTrade[];
};

export type Side = "buy" | "sell";
export type Candidate = { chain: string; chainName: string; address: string; symbol: string; name: string; liquidityUsd: number | null; verified?: boolean;
  volume24h?: number | null; change24h?: number | null; createdAt?: number | null };
export type PopularCoin = { id: string; label: string; note: string; chain: string; address: string };
export type Fact = { stance: "for" | "against" | "unknown"; title: string; detail: string; source: string };
export type IdeaCheck = {
  side: Side;
  token: { chain: string; chainName: string; address: string; symbol: string; name: string; explorerUrl: string; dexUrl: string };
  market: {
    priceUsd: number | null; change: { h1: number | null; h6: number | null; h24: number | null };
    liquidityUsd: number; volume24h: number; buys24h: number; sells24h: number; fdv: number | null;
    firstPoolAt: number | null; pools: number; dex: string; url: string;
  } | null;
  contract: {
    honeypot: boolean | null; buyTax: number | null; sellTax: number | null; mintable: boolean | null;
    openSource: boolean | null; owner: "none" | "present" | "unknown"; holders: number | null; top10Pct: number | null; poolPct: number | null;
  } | null;
  wallets: {
    name: string; address: string; source: "yours" | "explore"; held: number | null;
    boughtUsd: number; soldUsd: number; buys: number; sells: number; lastTs: number | null;
  }[];
  facts: Fact[]; unavailable: string[]; checkedAt: number;
  activity: {
    buyers24h: number; sellers24h: number; volume1h: number; volume24h: number; bigOver: number;
    bigTrades: { ts: number; side: "buy" | "sell"; usd: number; amount: number; wallet: string; tx: string; walletName: string | null; following: boolean }[];
    bigBuyUsd: number; bigSellUsd: number; bigBuys: number; bigSells: number; botTrades: number;
  } | null;
  about: {
    description: string; categories: string[]; website: string; twitter: string; telegram: string; discord: string;
    holders: { count: number | null; top10: number | null; r11to30: number | null; r31to50: number | null; rest: number | null } | null;
  } | null;
  news: { title: string; url: string; source: string; ts: number }[];
  profile: {
    id: string; symbol: string; rank: number | null; marketCap: number | null; fdv: number | null;
    ath: number | null; athDate: number | null; fromAth: number | null;
    circulating: number | null; total: number | null; max: number | null;
    change7d: number | null; change30d: number | null; change1y: number | null; watchers: number | null; url: string;
  } | null;
  history: { closes: [number, number][]; change7d: number | null; change30d: number | null; high90: number; low90: number } | null;
  perp: { coin: string; fundingApr: number; openInterestUsd: number; volume24hUsd: number; url: string } | null;
  mood: { value: number; label: string; weekAgo: number | null } | null;
};

export type ChatMessage = { role: "user" | "assistant"; content: string };

// Вопрос ассистенту. Ответ приходит потоком событий: onText получает куски текста по мере их появления.
export async function askAssistant(body: { chain: string; token: string; side: Side; messages: ChatMessage[] },
  onText: (t: string) => void, signal: AbortSignal): Promise<void> {
  let res: Response;
  try {
    res = await fetch("/api/idea/ask", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      credentials: "same-origin", signal,
    });
  } catch (e) {
    if (signal.aborted) throw e;
    throw new ApiError(0, "Cannot reach the server.");
  }
  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(res.status, (data as { error?: string }).error ?? "Something went wrong.");
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += value;
    let cut: number;
    while ((cut = buf.indexOf("\n\n")) >= 0) {
      const chunk = buf.slice(0, cut);
      buf = buf.slice(cut + 2);
      const event = /^event: ?(.*)$/m.exec(chunk)?.[1]?.trim() ?? "message";
      const data = chunk.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.replace(/^data: ?/, "")).join("\n");
      if (event === "text") onText(JSON.parse(data) as string);
      else if (event === "error") throw new ApiError(503, JSON.parse(data) as string);
      else if (event === "done") return;
    }
  }
}

export type FuturesRow = { coin: string; price: number; change24h: number | null; fundingApr: number; openInterestUsd: number; volume24hUsd: number; url: string };
export type PoolRow = {
  chain: string; chainName: string; token: string; symbol: string; price: number | null; change1h: number | null; change24h: number | null;
  volume24h: number | null; liquidity: number | null; ageHours: number | null; buys24h: number | null; sells24h: number | null;
};
export type Overview = {
  mood: { value: number; label: string; weekAgo: number | null } | null;
  futures: FuturesRow[] | null; trending: PoolRow[] | null; fresh: PoolRow[] | null;
};
