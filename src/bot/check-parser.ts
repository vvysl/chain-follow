// Проверка разбора на живых транзакциях: npm run bot:check
// Берёт свежие обмены из каждой сети и показывает, как бот их понял. Ссылки можно сверить в обозревателе.
import WebSocket from "ws";
import { CHAINS, type Chain } from "./chains.js";
import { prices, rpc } from "./rpc.js";
import { parseTx } from "./trade.js";

const SWAPS = [
  "0xd78ad95fa46c994b6551d0da85fc275fe613ce37657fb8d5e3d130840159d822", // Uniswap v2
  "0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67", // Uniswap v3
  "0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f", // Uniswap v4
];
const SAMPLE = 60;

// Хеши транзакций с обменами из живого потока за `seconds` секунд.
function liveSwaps(c: Chain, seconds: number): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const found = new Set<string>();
    const ws = new WebSocket(c.ws);
    ws.on("error", reject);
    ws.on("open", () => {
      ws.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_subscribe", params: ["logs", { topics: [SWAPS] }] }));
      setTimeout(() => ws.close(), seconds * 1000);
    });
    ws.on("message", (d) => {
      const log = JSON.parse(d.toString()).params?.result;
      if (log?.transactionHash) found.add(log.transactionHash);
    });
    ws.on("close", () => setTimeout(() => resolve([...found]), 5000)); // последние блоки должны закрыться
  });
}

const px = await prices();
console.log(`ETH $${px.eth}, BTC $${px.btc}`);

for (const c of CHAINS) {
  // Адреса известных токенов заданы вручную: сверяем их с самой сетью.
  for (const [address, k] of Object.entries({ ...c.known, [c.wrapped]: { symbol: "WETH", decimals: 18 } })) {
    const [s, d] = await rpc(c, [
      ["eth_call", [{ to: address, data: "0x95d89b41" }, "latest"]],
      ["eth_call", [{ to: address, data: "0x313ce567" }, "latest"]],
    ], true);
    const symbol = s ? Buffer.from(s.slice(2), "hex").toString("latin1").replace(/[^\x21-\x7e]/g, "") : "нет ответа";
    if (!symbol.includes(k.symbol) || Number(d) !== k.decimals) {
      console.log(`!! ${c.name} ${address}: ждали ${k.symbol}/${k.decimals}, в сети ${symbol}/${Number(d)}`);
    }
  }

  const all = await liveSwaps(c, 25);
  const step = Math.max(1, Math.floor(all.length / SAMPLE));
  const picked = all.filter((_, i) => i % step === 0).slice(0, SAMPLE);

  const counts: Record<string, number> = {};
  const examples: string[] = [];
  for (const tx of picked) {
    let kind: string;
    try {
      const [t] = await rpc(c, [["eth_getTransactionByHash", [tx]]]);
      const r = await parseTx(c, tx, t.from.toLowerCase());
      kind = r.kind === "trade" ? r.trade.side : r.kind;
      if (r.kind === "trade") {
        const x = r.trade;
        examples.push(
          `${x.side} ${x.amount.toPrecision(5)} ${x.symbol} / ${x.quote_amount.toPrecision(5)} ${x.quote_symbol}` +
            ` = $${x.usd?.toFixed(2) ?? "?"}  ${c.explorer}/tx/${tx}`,
        );
      } else examples.push(`${kind}  ${c.explorer}/tx/${tx}`);
    } catch (e) {
      kind = "ошибка";
      examples.push(`${(e as Error).message}  ${tx}`);
    }
    counts[kind] = (counts[kind] ?? 0) + 1;
  }
  console.log(`\n${c.name}: транзакций с обменом ${all.length}, проверено ${picked.length}`, counts);
  console.log(examples.slice(0, 14).join("\n"));
}
