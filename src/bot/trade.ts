// Разбор транзакции: что кошелёк отдал и что получил. Не зависит от конкретной биржи.
import type { Chain } from "./chains.js";
import { db, type Trade } from "./db.js";
import { hex, prices, rpc, unpad } from "./rpc.js";

export const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const NATIVE = "native";
const ZERO = "0x0000000000000000000000000000000000000000";
const DUST_USD = 1; // сдача и мелкие комиссии рядом с основной суммой

type Log = { address: string; topics: string[]; data: string };
export type Parsed = { kind: "trade"; trade: Trade } | { kind: "transfer" | "complex" | "none" };
type Leg = { token: string; symbol: string; amount: number; usd: number | null; rank: number };

function decodeString(r: string | null): string {
  if (!r || r.length < 66) return "";
  const b = Buffer.from(r.slice(2), "hex");
  const raw = b.length >= 96 ? b.subarray(64, 64 + Math.min(Number(BigInt(`0x${r.slice(66, 130)}`)), 64)) : b;
  // название задаёт создатель токена: убираем управляющие и невидимые символы, режем длину
  return raw.toString("utf8").replace(/[\p{C}\p{Z}]+/gu, " ").trim().slice(0, 20);
}

export async function tokenMeta(chain: Chain, address: string): Promise<{ symbol: string; decimals: number } | null> {
  const known = chain.known[address];
  if (known) return known;
  const row = db.prepare("SELECT symbol, decimals FROM token_meta WHERE chain = ? AND address = ?").get(chain.id, address);
  if (row) return row as { symbol: string; decimals: number };
  const [s, d] = await rpc(chain, [
    ["eth_call", [{ to: address, data: "0x95d89b41" }, "latest"]],
    ["eth_call", [{ to: address, data: "0x313ce567" }, "latest"]],
  ], true);
  if (!d || d === "0x") return null; // не ERC-20
  const decimals = Number(BigInt(d));
  if (decimals > 36) return null;
  const symbol = decodeString(s) || "?";
  db.prepare("INSERT OR REPLACE INTO token_meta VALUES (?, ?, ?, ?)").run(chain.id, address, symbol, decimals);
  return { symbol, decimals };
}

export async function parseTx(chain: Chain, tx: string, wallet: string): Promise<Parsed> {
  const [receipt, t] = await rpc(chain, [
    ["eth_getTransactionReceipt", [tx]],
    ["eth_getTransactionByHash", [tx]],
  ]);
  if (!receipt || !t?.blockNumber) throw new Error(`${chain.id}: транзакция ещё не в блоке`);
  if (receipt.status !== "0x1") return { kind: "none" };

  const n = Number(receipt.blockNumber);
  const [block, after, before, nonceAfter, nonceBefore] = await rpc(chain, [
    ["eth_getBlockByNumber", [hex(n), false]],
    ["eth_getBalance", [wallet, hex(n)]],
    ["eth_getBalance", [wallet, hex(n - 1)]],
    ["eth_getTransactionCount", [wallet, hex(n)]],
    ["eth_getTransactionCount", [wallet, hex(n - 1)]],
  ]);
  if (!block) throw new Error(`${chain.id}: блок ещё не готов`);

  const delta = new Map<string, bigint>();
  const add = (token: string, v: bigint) => delta.set(token, (delta.get(token) ?? 0n) + v);
  const minted = new Set<string>(); // выпущено кошельку или сожжено у него: доли пулов, депозиты, мосты

  for (const l of receipt.logs as Log[]) {
    if (l.topics[0] !== TRANSFER || l.topics.length !== 3 || l.data.length < 66) continue; // 4 темы — это NFT
    const from = unpad(l.topics[1]!), to = unpad(l.topics[2]!);
    if (from !== wallet && to !== wallet) continue;
    const token = l.address.toLowerCase();
    const value = BigInt(l.data.slice(0, 66));
    if (from === wallet) add(token, -value);
    if (to === wallet) add(token, value);
    if ((from === ZERO || to === ZERO) && token !== chain.wrapped) minted.add(token);
  }

  // Полученный ETH в событиях не виден, поэтому смотрим, как изменился баланс за блок.
  const sender = t.from.toLowerCase() === wallet;
  const fee = BigInt(receipt.gasUsed) * BigInt(receipt.effectiveGasPrice) + BigInt(receipt.l1Fee ?? 0);
  const ownTxs = Number(nonceAfter) - Number(nonceBefore);
  if (ownTxs <= 1) add(chain.wrapped, BigInt(after) - BigInt(before) + (sender ? fee : 0n));
  else if (sender) add(chain.wrapped, -BigInt(t.value)); // несколько транзакций в блоке: баланс не разделить

  const px = await prices();
  const legs: Leg[] = [];
  for (const [token, raw] of delta) {
    if (raw === 0n) continue;
    const isEth = token === chain.wrapped;
    const meta = isEth ? { symbol: "ETH", decimals: 18 } : await tokenMeta(chain, token);
    if (!meta) continue;
    const amount = Number(raw) / 10 ** meta.decimals;
    const kind = isEth ? "eth" : chain.known[token]?.price;
    const price = kind === "usd" ? 1 : kind ? px[kind] : null;
    legs.push({
      token: isEth ? NATIVE : token, symbol: meta.symbol, amount,
      usd: price === null ? null : Math.abs(amount) * price,
      rank: kind === "usd" ? 0 : kind ? 1 : 2, // доллары → ETH и BTC → остальные токены
    });
  }

  const side = (sign: number) => {
    const all = legs.filter((l) => Math.sign(l.amount) === sign);
    const big = all.filter((l) => l.usd === null || l.usd >= DUST_USD);
    return big.length ? big : all;
  };
  const got = side(1), gave = side(-1);
  if (!got.length && !gave.length) return { kind: "none" };
  if (!got.length || !gave.length) return { kind: "transfer" };
  if (got.length > 1 || gave.length > 1 || minted.has(got[0]!.token) || minted.has(gave[0]!.token)) return { kind: "complex" };

  const g = got[0]!, p = gave[0]!;
  // Чужую транзакцию с двумя неизвестными токенами легко подделать: любой контракт может выпустить событие «перевод».
  if (!sender && g.rank === 2 && p.rank === 2) return { kind: "none" };

  const action = g.rank > p.rank ? "buy" : g.rank < p.rank ? "sell" : "swap";
  const [main, quote] = action === "sell" ? [p, g] : [g, p];
  return {
    kind: "trade",
    trade: {
      chain: chain.id, tx, wallet, side: action,
      token: main.token, symbol: main.symbol, amount: Math.abs(main.amount),
      quote_token: quote.token, quote_symbol: quote.symbol, quote_amount: Math.abs(quote.amount),
      usd: quote.usd ?? main.usd, ts: Number(block.timestamp) * 1000,
    },
  };
}
