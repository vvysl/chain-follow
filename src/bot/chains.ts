// Сети EVM: адреса узлов и токены, у которых мы знаем цену.
export type Known = { symbol: string; decimals: number; price: "usd" | "eth" | "btc" };
export type Chain = {
  id: "eth" | "base" | "arb";
  name: string;
  http: string;
  ws: string;
  logs: string;           // узел для поиска событий за прошлое: PublicNode такой поиск не даёт
  logsRange: number;      // сколько блоков он отдаёт за один запрос
  explorer: string;
  wrapped: string;        // WETH считаем тем же самым, что ETH
  blockS: number;         // начальное значение; при догонке измеряется заново
  known: Record<string, Known>; // адреса в нижнем регистре
};

const usd = (symbol: string, decimals = 6): Known => ({ symbol, decimals, price: "usd" });
const btc = (symbol: string): Known => ({ symbol, decimals: 8, price: "btc" });

export const CHAINS: Chain[] = [
  {
    id: "eth", name: "Ethereum", blockS: 12,
    http: process.env.ETH_HTTP ?? "https://ethereum-rpc.publicnode.com",
    ws: process.env.ETH_WS ?? "wss://ethereum-rpc.publicnode.com",
    logs: process.env.ETH_LOGS ?? "https://eth.drpc.org", logsRange: 100,
    explorer: "https://etherscan.io",
    wrapped: "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2",
    known: {
      "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48": usd("USDC"),
      "0xdac17f958d2ee523a2206206994597c13d831ec7": usd("USDT"),
      "0x6b175474e89094c44da98b954eedeac495271d0f": usd("DAI", 18),
      "0x2260fac5e5542a773aa44fbcfedf7c193bc2c599": btc("WBTC"),
      "0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf": btc("cbBTC"),
    },
  },
  {
    id: "base", name: "Base", blockS: 0.2,
    http: process.env.BASE_HTTP ?? "https://base-rpc.publicnode.com",
    ws: process.env.BASE_WS ?? "wss://base-rpc.publicnode.com",
    logs: process.env.BASE_LOGS ?? "https://base.drpc.org", logsRange: 100,
    explorer: "https://basescan.org",
    wrapped: "0x4200000000000000000000000000000000000006",
    known: {
      "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913": usd("USDC"),
      "0xd9aaec86b65d86f6a7b5b1b0c42ffa531710b6ca": usd("USDbC"),
      "0x50c5725949a6f0c72e6c4a641f24049a917db0cb": usd("DAI", 18),
      "0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf": btc("cbBTC"),
    },
  },
  {
    id: "arb", name: "Arbitrum", blockS: 0.25,
    http: process.env.ARB_HTTP ?? "https://arb1.arbitrum.io/rpc",
    ws: process.env.ARB_WS ?? "wss://arbitrum-one-rpc.publicnode.com",
    logs: process.env.ARB_LOGS ?? "https://arb1.arbitrum.io/rpc", logsRange: 1000,
    explorer: "https://arbiscan.io",
    wrapped: "0x82af49447d8a07e3bd95bd0d56f35241523fbab1",
    known: {
      "0xaf88d065e77c8cc2239327c5edb3a432268e5831": usd("USDC"),
      "0xff970a61a04b1ca14834a43f5de4533ebddb5cc8": usd("USDC.e"),
      "0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9": usd("USDT"),
      "0xda10009cbd5d07dd0cecc66161fc93d7c9000da1": usd("DAI", 18),
      "0x2f2a2543b76a4166549f7aab2e75bef0aefc5b0f": btc("WBTC"),
    },
  },
];
export const chainById = (id: string) => CHAINS.find((c) => c.id === id)!;
