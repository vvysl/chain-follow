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
    throw new ApiError(0, "Нет связи с сервером.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, (data as { error?: string }).error ?? "Что-то пошло не так.");
  return data as T;
}

export type Chain = { id: string; name: string; explorer: string };
export type Me = { id: number; minUsd: number; botActive: boolean; maxWallets: number; bot: string | null; chains: Chain[] };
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
