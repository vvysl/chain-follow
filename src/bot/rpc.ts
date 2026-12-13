import { CHAINS, type Chain } from "./chains.js";

type Call = [method: string, params: unknown[]];
type Reply = { id: number; result?: any; error?: { message: string } };

// Несколько запросов к узлу одним пакетом. Ошибка любого — ошибка всего пакета,
// кроме allowErrors: тогда на месте ошибки null.
export async function rpc(chain: Chain, calls: Call[], allowErrors = false, url = chain.http): Promise<any[]> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(calls.map(([method, params], id) => ({ jsonrpc: "2.0", id, method, params }))),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`${chain.id}: HTTP ${res.status}`);
  const body = (await res.json()) as Reply[] | Reply;
  if (!Array.isArray(body)) throw new Error(`${chain.id}: ${body.error?.message ?? "неожиданный ответ"}`);
  return calls.map(([method], id) => {
    const r = body.find((x) => x.id === id);
    if (r && !r.error) return r.result;
    if (allowErrors) return null;
    throw new Error(`${chain.id} ${method}: ${r?.error?.message ?? "нет ответа"}`);
  });
}

export const hex = (n: number) => `0x${n.toString(16)}`;
export const pad = (address: string) => `0x${address.slice(2).toLowerCase().padStart(64, "0")}`;
export const unpad = (topic: string) => `0x${topic.slice(26).toLowerCase()}`;

// Цены ETH и BTC из Chainlink в сети Ethereum, раз в минуту.
const FEEDS = {
  eth: "0x5f4ec3df9cbd43714fe2740f5e3616155c5b8419",
  btc: "0xf4030086522a5beea4988f8ca5b36dbc97bee88c",
};
let cache: { at: number; eth: number; btc: number } | undefined;
export async function prices() {
  if (cache && Date.now() - cache.at < 60_000) return cache;
  try {
    const call = (to: string): Call => ["eth_call", [{ to, data: "0xfeaf968c" }, "latest"]]; // latestRoundData()
    const [e, b] = await rpc(CHAINS[0]!, [call(FEEDS.eth), call(FEEDS.btc)]);
    const parse = (r: string) => Number(BigInt(`0x${r.slice(2 + 64, 2 + 128)}`)) / 1e8;
    cache = { at: Date.now(), eth: parse(e), btc: parse(b) };
  } catch (e) {
    if (!cache) throw e;
    cache.at = Date.now() - 45_000; // старая цена лучше, чем никакой; скоро попробуем снова
  }
  return cache;
}
