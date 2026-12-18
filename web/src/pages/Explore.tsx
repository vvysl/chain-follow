import { useCallback, useEffect, useState } from "react";
import { api, type ExploreWallet, type Me } from "../api";
import { ago, fmt, fmtUsd, short } from "../format";

const VERB = { buy: "bought", sell: "sold", swap: "swapped" } as const;

export function Explore({ me }: { me: Me }) {
  const [list, setList] = useState<ExploreWallet[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");

  const load = useCallback(async () => {
    try {
      setList((await api<{ wallets: ExploreWallet[] }>("/api/explore")).wallets);
      setError("");
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => {
    void load();
    const t = setInterval(load, 30_000);
    return () => clearInterval(t);
  }, [load]);

  const toggle = async (w: ExploreWallet) => {
    setBusy(w.address);
    setError("");
    try {
      if (w.following) await api(`/api/wallets/${w.address}`, { method: "DELETE" });
      else await api("/api/wallets", { method: "POST", body: { address: w.address, name: w.name } });
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  };

  const explorer = (chain: string) => me.chains.find((c) => c.id === chain)?.explorer ?? "";
  const chainName = (chain: string) => me.chains.find((c) => c.id === chain)?.name ?? chain;

  return (
    <section>
      <div className="head"><h2>Explore</h2></div>
      <p className="muted">
        Public wallets worth watching. Names come from public ENS records; we do not verify who owns an address.
        What you see is what these wallets did on the blockchain, not a recommendation.
      </p>
      {error && <p className="error">{error}</p>}
      {list === null ? (
        <p className="muted">Loading…</p>
      ) : list.length === 0 ? (
        <div className="card empty"><p>The list is empty for now.</p></div>
      ) : (
        <div className="explore">
          {list.map((w) => (
            <div className="card" key={w.address}>
              <div className="exhead">
                <div>
                  <h3>{w.name}</h3>
                  <p className="muted small">{w.note} · <span className="mono">{short(w.address)}</span></p>
                </div>
                <button className={w.following ? "ghost" : "btn"} disabled={busy === w.address} onClick={() => toggle(w)}>
                  {w.following ? "Following ✓" : "Follow"}
                </button>
              </div>
              <p className="muted small">
                {w.trades30d > 0
                  ? `${w.trades30d} trade${w.trades30d === 1 ? "" : "s"} in the last 30 days, last ${ago(w.lastTs!)}`
                  : "No trades seen yet. We started watching this wallet recently."}
              </p>
              {w.recent.length > 0 && (
                <ul className="recent">
                  {w.recent.map((t) => (
                    <li key={`${t.chain}${t.tx}`}>
                      <span className={`badge ${t.side}`}>{VERB[t.side]}</span>{" "}
                      <b>{fmt(t.amount)} {t.symbol}</b> for {fmt(t.quoteAmount)} {t.quoteSymbol}
                      {t.usd === null ? "" : ` ≈ ${fmtUsd(t.usd)}`}{" "}
                      <span className="chip">{chainName(t.chain)}</span>{" "}
                      <span className="muted small">{ago(t.ts)}</span>{" "}
                      <a href={`${explorer(t.chain)}/tx/${t.tx}`} target="_blank" rel="noopener noreferrer">open ↗</a>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
