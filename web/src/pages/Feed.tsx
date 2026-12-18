import { useCallback, useEffect, useState } from "react";
import { api, type Me, type Trade, type Wallet } from "../api";
import { ago, fmt, fmtUsd, fullDate, short } from "../format";

const SIDE = { buy: ["Bought", "buy"], sell: ["Sold", "sell"], swap: ["Swapped", "swap"] } as const;

export function Feed({ me }: { me: Me }) {
  const [trades, setTrades] = useState<Trade[] | null>(null);
  const [wallets, setWallets] = useState<Wallet[]>([]);
  const [chain, setChain] = useState("");
  const [side, setSide] = useState("");
  const [wallet, setWallet] = useState("");
  const [minUsd, setMinUsd] = useState("");
  const [limit, setLimit] = useState(100);
  const [error, setError] = useState("");
  const [updated, setUpdated] = useState(0);

  const load = useCallback(async () => {
    const q = new URLSearchParams({ limit: String(limit) });
    if (chain) q.set("chain", chain);
    if (side) q.set("side", side);
    if (wallet) q.set("wallet", wallet);
    if (Number(minUsd) > 0) q.set("minUsd", minUsd);
    try {
      setTrades((await api<{ trades: Trade[] }>(`/api/feed?${q}`)).trades);
      setUpdated(Date.now());
      setError("");
    } catch (e) {
      setError((e as Error).message);
    }
  }, [chain, side, wallet, minUsd, limit]);

  useEffect(() => {
    void load();
    const t = setInterval(load, 10_000);
    return () => clearInterval(t);
  }, [load]);
  useEffect(() => void api<{ wallets: Wallet[] }>("/api/wallets").then((r) => setWallets(r.wallets)).catch(() => {}), []);

  const chainName = (id: string) => me.chains.find((c) => c.id === id)?.name ?? id;
  const explorer = (id: string) => me.chains.find((c) => c.id === id)?.explorer ?? "";

  return (
    <section>
      <div className="head">
        <h2>Trade feed</h2>
        <span className="muted small">{updated ? `updated ${ago(updated)}, every 10 s` : ""}</span>
      </div>
      <div className="filters">
        <select value={chain} onChange={(e) => setChain(e.target.value)} aria-label="Network">
          <option value="">All networks</option>
          {me.chains.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <select value={side} onChange={(e) => setSide(e.target.value)} aria-label="Action">
          <option value="">All actions</option>
          <option value="buy">Buys</option>
          <option value="sell">Sells</option>
          <option value="swap">Swaps</option>
        </select>
        <select value={wallet} onChange={(e) => setWallet(e.target.value)} aria-label="Wallet">
          <option value="">All wallets</option>
          {wallets.map((w) => <option key={w.address} value={w.address}>{w.name}</option>)}
        </select>
        <input type="number" min="0" inputMode="decimal" placeholder="min $" value={minUsd}
          onChange={(e) => setMinUsd(e.target.value)} aria-label="Minimum amount in dollars" />
      </div>
      {error && <p className="error">{error}</p>}
      {trades === null ? (
        <p className="muted">Loading…</p>
      ) : trades.length === 0 ? (
        <div className="card empty">
          <p>No trades yet.</p>
          <p className="muted">
            {wallets.length === 0
              ? <>Add wallets on the <a href="#/wallets">Wallets</a> tab. Their buys and sells will appear here as soon as they happen.</>
              : "New trades of your wallets will show up here. Trades from before you added a wallet are not loaded."}
          </p>
        </div>
      ) : (
        <>
          <div className="tablewrap">
            <table className="cards">
              <thead>
                <tr><th>Time</th><th>Wallet</th><th>Action</th><th>Token</th><th className="num">Amount</th><th>Price</th><th className="num">$</th><th /></tr>
              </thead>
              <tbody>
                {trades.map((t) => {
                  const [label, cls] = SIDE[t.side];
                  const native = t.token === "native";
                  return (
                    <tr key={t.id}>
                      <td data-label="Time" title={fullDate(t.ts)}>{ago(t.ts)}</td>
                      <td data-label="Wallet"><span><b>{t.walletName}</b> <span className="chip">{chainName(t.chain)}</span></span></td>
                      <td data-label="Action"><span className={`badge ${cls}`}>{label}</span></td>
                      <td data-label="Token">
                        <span>
                          {native ? t.symbol : <a href={`#/check/${t.chain}/${t.token}/buy`} title={`Check ${t.symbol}`}>{t.symbol}</a>}
                          {!native && <span className="muted small mono tokaddr"> {short(t.token)}</span>}
                        </span>
                      </td>
                      <td data-label="Amount" className="num mono">{fmt(t.amount)}</td>
                      <td data-label="Price" className="mono">{t.side === "sell" ? "got " : "for "}{fmt(t.quoteAmount)} {t.quoteSymbol}</td>
                      <td data-label="$" className="num mono">{t.usd === null ? "—" : fmtUsd(t.usd)}</td>
                      <td data-label="Transaction"><a href={`${explorer(t.chain)}/tx/${t.tx}`} target="_blank" rel="noopener noreferrer" title="Open the transaction">open ↗</a></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {trades.length >= limit && limit < 500 && (
            <button className="ghost more" onClick={() => setLimit(limit + 100)}>Show more</button>
          )}
        </>
      )}
    </section>
  );
}
