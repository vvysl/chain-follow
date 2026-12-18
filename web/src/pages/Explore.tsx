import { useCallback, useEffect, useState } from "react";
import { api, type ExploreWallet, type FuturesRow, type Me, type Overview, type PoolRow } from "../api";
import { ago, fmt, fmtUsd, short } from "../format";

const VERB = { buy: "bought", sell: "sold", swap: "swapped" } as const;

const compact = (n: number | null) => {
  if (n === null) return "—";
  if (n >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `$${(n / 1e3).toFixed(0)}K`;
  return `$${Math.round(n)}`;
};
const pct = (n: number | null) => (n === null ? "—" : `${n > 0 ? "+" : ""}${n.toFixed(1)}%`);
const tone = (n: number | null) => (n === null ? "" : n > 0 ? "up" : n < 0 ? "down" : "");
const priceOf = (n: number | null) => (n === null ? "—" : n >= 1 ? `$${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}` : `$${Number(n.toPrecision(3))}`);
const age = (h: number | null) => (h === null ? "—" : h < 1 ? "<1 h" : h < 48 ? `${Math.round(h)} h` : `${Math.round(h / 24)} d`);

function Mood({ m }: { m: NonNullable<Overview["mood"]> }) {
  return (
    <div className="card mood">
      <div className="moodnum" style={{ color: m.value < 25 ? "var(--red)" : m.value < 45 ? "var(--amber)" : m.value < 55 ? "var(--text)" : "var(--green)" }}>{m.value}</div>
      <div>
        <h3>Market mood: {m.label}</h3>
        <p className="muted small">
          Fear &amp; Greed index, 0 is extreme fear, 100 is extreme greed.
          {m.weekAgo !== null && ` A week ago it was ${m.weekAgo}.`} It describes the whole market, not one coin.
        </p>
      </div>
    </div>
  );
}

function Pools({ title, note, rows, empty }: { title: string; note: string; rows: PoolRow[] | null; empty: string }) {
  return (
    <div className="card">
      <h3>{title}</h3>
      <p className="muted small">{note}</p>
      {rows === null ? <p className="muted small">Unavailable right now. Try again in a minute.</p>
        : rows.length === 0 ? <p className="muted small">{empty}</p> : (
        <div className="tablewrap inner">
          <table className="market">
            <thead><tr><th>Token</th><th>Price</th><th>1 h</th><th>24 h</th><th>Volume 24 h</th><th>Liquidity</th><th>Age</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={`${r.chain}${r.token}`}>
                  <td><a href={`#/check/${r.chain}/${r.token}/buy`}><b>{r.symbol}</b></a> <span className="chip">{r.chainName}</span></td>
                  <td>{priceOf(r.price)}</td>
                  <td className={tone(r.change1h)}>{pct(r.change1h)}</td>
                  <td className={tone(r.change24h)}>{pct(r.change24h)}</td>
                  <td>{compact(r.volume24h)}</td>
                  <td>{compact(r.liquidity)}</td>
                  <td>{age(r.ageHours)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function Futures({ title, note, rows, kind }: { title: string; note: string; rows: FuturesRow[]; kind: "move" | "funding" }) {
  return (
    <div className="card">
      <h3>{title}</h3>
      <p className="muted small">{note}</p>
      <div className="tablewrap inner">
        <table className="market">
          <thead><tr><th>Coin</th><th>Price</th><th>24 h</th><th>Funding / year</th><th>Open interest</th><th>Volume 24 h</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.coin}>
                <td><a href={r.url} target="_blank" rel="noopener noreferrer"><b>{r.coin}</b> ↗</a></td>
                <td>{priceOf(r.price)}</td>
                <td className={kind === "move" ? tone(r.change24h) : ""}>{pct(r.change24h)}</td>
                <td className={kind === "funding" ? (r.fundingApr > 0 ? "up" : "down") : ""}>{pct(r.fundingApr)}</td>
                <td>{compact(r.openInterestUsd)}</td>
                <td>{compact(r.volume24hUsd)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Market() {
  const [o, setO] = useState<Overview | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    let live = true;
    const load = () => api<Overview>("/api/market").then((r) => live && (setO(r), setErr(""))).catch((e) => live && setErr((e as Error).message));
    void load();
    const t = setInterval(load, 120_000);
    return () => { live = false; clearInterval(t); };
  }, []);
  if (err && !o) return <p className="error">{err}</p>;
  if (!o) return <p className="muted">Loading the market…</p>;
  const fut = o.futures ?? [];
  const movers = [...fut].filter((r) => r.change24h !== null).sort((a, b) => b.change24h! - a.change24h!);
  const crowded = [...fut].sort((a, b) => Math.abs(b.fundingApr) - Math.abs(a.fundingApr)).slice(0, 8);
  return (
    <>
      {o.mood && <Mood m={o.mood} />}
      <Pools title="Trending on-chain" rows={o.trending} empty="Nothing to show right now."
        note="The most traded pools on Ethereum, Base and Arbitrum in the last 24 hours, with at least $50K of liquidity. Click a token to check an idea about it." />
      <Pools title="Fresh pools" rows={o.fresh} empty="No new pools with real trading yet."
        note="Newly created pools that already trade. This is the riskiest part of the market: many of these tokens disappear within days. Check the contract before anything else." />
      {fut.length > 0 && (
        <>
          <Futures title="Biggest gainers, futures" kind="move" rows={movers.slice(0, 8)}
            note="Coins that rose the most in 24 hours among liquid Hyperliquid futures." />
          <Futures title="Biggest losers, futures" kind="move" rows={movers.slice(-8).reverse()}
            note="Coins that fell the most in 24 hours among liquid Hyperliquid futures." />
          <Futures title="Most crowded trades" kind="funding" rows={crowded}
            note="Highest funding rates. A positive rate means longs pay shorts: the market leans long. A negative rate means the opposite. It shows positioning, not where the price goes." />
        </>
      )}
      <p className="muted small">Sources: GeckoTerminal, Hyperliquid, alternative.me. Public data, not a recommendation.</p>
    </>
  );
}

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
        What the market is doing right now: where the trading is, what is moving and how crowded the trades are.
        Below it, public wallets worth watching.
      </p>
      <Market />
      <div className="head"><h2>Wallets to follow</h2></div>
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
