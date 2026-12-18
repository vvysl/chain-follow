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

type Dir = "asc" | "desc";
function useSort<K extends string>(key: K, dir: Dir = "desc") {
  const [sort, setSort] = useState<{ key: K; dir: Dir }>({ key, dir });
  const toggle = (k: K) => setSort((s) => (s.key === k ? { key: k, dir: s.dir === "desc" ? "asc" : "desc" } : { key: k, dir: "desc" }));
  return { sort, setSort, toggle };
}
const sortBy = <T,>(rows: T[], get: (r: T) => number | null, dir: Dir) =>
  [...rows].sort((a, b) => {
    const x = get(a), y = get(b);
    if (x === null && y === null) return 0;
    if (x === null) return 1;   // пустые значения всегда внизу
    if (y === null) return -1;
    return dir === "desc" ? y - x : x - y;
  });
function Th<K extends string>({ k, label, sort, toggle }: { k: K; label: string; sort: { key: K; dir: Dir }; toggle: (k: K) => void }) {
  const on = sort.key === k;
  return (
    <th aria-sort={on ? (sort.dir === "desc" ? "descending" : "ascending") : "none"}>
      <button type="button" className={`thbtn${on ? " on" : ""}`} onClick={() => toggle(k)}>{label}{on ? (sort.dir === "desc" ? " ↓" : " ↑") : ""}</button>
    </th>
  );
}

const STABLE = /^[ws]?(usd|eur|dai|frax|lusd|susd|gho|crvusd|pyusd|fdusd|tusd|usde|usds|usdc|usdt|usdg|usdb)|usd[a-z0-9]?$/i;
const WRAPPED = /^(w?eth|wbtc|cbbtc|cbeth|wsteth|weeth|steth|reth)$/i;

type PoolKey = "volume24h" | "change1h" | "change24h" | "liquidity" | "ageHours" | "price";
const POOL_SORTS: { key: PoolKey; dir: Dir; label: string }[] = [
  { key: "volume24h", dir: "desc", label: "Most traded" },
  { key: "change24h", dir: "desc", label: "Top gainers" },
  { key: "change24h", dir: "asc", label: "Top losers" },
  { key: "liquidity", dir: "desc", label: "Most liquid" },
  { key: "ageHours", dir: "asc", label: "Newest" },
];

function Pools({ title, note, rows, empty, defaultSort }: {
  title: string; note: string; rows: PoolRow[] | null; empty: string; defaultSort: { key: PoolKey; dir: Dir };
}) {
  const { sort, setSort, toggle } = useSort<PoolKey>(defaultSort.key, defaultSort.dir);
  const [net, setNet] = useState("all");
  const [q, setQ] = useState("");
  const [hide, setHide] = useState(false);
  const [minLiq, setMinLiq] = useState(0);
  const [all, setAll] = useState(false);
  const nets = rows ? [...new Map(rows.map((r) => [r.chain, r.chainName])).entries()] : [];
  const shown = rows
    ? sortBy(
        rows.filter((r) =>
          (net === "all" || r.chain === net) &&
          (!hide || !(STABLE.test(r.symbol) || WRAPPED.test(r.symbol))) &&
          (r.liquidity ?? 0) >= minLiq &&
          (!q.trim() || r.symbol.toLowerCase().includes(q.trim().toLowerCase()))),
        (r) => r[sort.key], sort.dir)
    : [];
  const list = all ? shown : shown.slice(0, 12);
  return (
    <div className="card">
      <h3>{title}</h3>
      <p className="muted small">{note}</p>
      {rows === null ? <p className="muted small">Unavailable right now. Try again in a minute.</p>
        : rows.length === 0 ? <p className="muted small">{empty}</p> : (
        <>
          <div className="filters">
            <div className="seg small" role="group" aria-label="Network">
              <button type="button" className={net === "all" ? "on" : ""} onClick={() => setNet("all")}>All</button>
              {nets.map(([id, name]) => <button type="button" key={id} className={net === id ? "on" : ""} onClick={() => setNet(id)}>{name}</button>)}
            </div>
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search ticker" aria-label="Search ticker" spellCheck={false} />
            <select value={minLiq} onChange={(e) => setMinLiq(Number(e.target.value))} aria-label="Minimum liquidity">
              <option value={0}>Any liquidity</option>
              <option value={100_000}>Liquidity ≥ $100K</option>
              <option value={1_000_000}>Liquidity ≥ $1M</option>
              <option value={10_000_000}>Liquidity ≥ $10M</option>
            </select>
            <label className="check"><input type="checkbox" checked={hide} onChange={(e) => setHide(e.target.checked)} /> Hide stablecoins and wrapped coins</label>
          </div>
          <div className="presets">
            {POOL_SORTS.map((p) => (
              <button type="button" key={p.label} className={`chipbtn${sort.key === p.key && sort.dir === p.dir ? " on" : ""}`}
                onClick={() => setSort({ key: p.key, dir: p.dir })}>{p.label}</button>
            ))}
          </div>
          {shown.length === 0 ? <p className="muted small">Nothing matches these filters.</p> : (
            <div className="tablewrap inner">
              <table className="market">
                <thead><tr>
                  <th>Token</th>
                  <Th k="price" label="Price" sort={sort} toggle={toggle} />
                  <Th k="change1h" label="1 h" sort={sort} toggle={toggle} />
                  <Th k="change24h" label="24 h" sort={sort} toggle={toggle} />
                  <Th k="volume24h" label="Volume 24 h" sort={sort} toggle={toggle} />
                  <Th k="liquidity" label="Liquidity" sort={sort} toggle={toggle} />
                  <Th k="ageHours" label="Age" sort={sort} toggle={toggle} />
                </tr></thead>
                <tbody>
                  {list.map((r) => (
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
          {shown.length > 12 && !all && <button type="button" className="link" onClick={() => setAll(true)}>Show all {shown.length}</button>}
        </>
      )}
    </div>
  );
}

type FutKey = "change24h" | "fundingApr" | "openInterestUsd" | "volume24hUsd" | "price" | "absFunding";
const FUT_SORTS: { key: FutKey; dir: Dir; label: string }[] = [
  { key: "volume24hUsd", dir: "desc", label: "Most traded" },
  { key: "change24h", dir: "desc", label: "Top gainers" },
  { key: "change24h", dir: "asc", label: "Top losers" },
  { key: "absFunding", dir: "desc", label: "Most crowded" },
  { key: "openInterestUsd", dir: "desc", label: "Biggest open interest" },
];
function Futures({ rows }: { rows: FuturesRow[] }) {
  const { sort, setSort, toggle } = useSort<FutKey>("volume24hUsd");
  const [q, setQ] = useState("");
  const [side, setSide] = useState<"all" | "long" | "short">("all");
  const [all, setAll] = useState(false);
  const get = (r: FuturesRow): number | null => (sort.key === "absFunding" ? Math.abs(r.fundingApr) : r[sort.key]);
  const shown = sortBy(
    rows.filter((r) => (!q.trim() || r.coin.toLowerCase().includes(q.trim().toLowerCase())) &&
      (side === "all" || (side === "long" ? r.fundingApr > 0 : r.fundingApr < 0))),
    get, sort.dir);
  const list = all ? shown : shown.slice(0, 12);
  return (
    <div className="card">
      <h3>Futures</h3>
      <p className="muted small">
        Liquid Hyperliquid futures. Funding is the yearly rate: positive means longs pay shorts, so the market leans long; negative means the opposite.
        It shows positioning, not where the price goes.
      </p>
      <div className="filters">
        <div className="seg small" role="group" aria-label="Positioning">
          <button type="button" className={side === "all" ? "on" : ""} onClick={() => setSide("all")}>All</button>
          <button type="button" className={side === "long" ? "on" : ""} onClick={() => setSide("long")}>Leaning long</button>
          <button type="button" className={side === "short" ? "on" : ""} onClick={() => setSide("short")}>Leaning short</button>
        </div>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search coin" aria-label="Search coin" spellCheck={false} />
      </div>
      <div className="presets">
        {FUT_SORTS.map((p) => (
          <button type="button" key={p.label} className={`chipbtn${sort.key === p.key && sort.dir === p.dir ? " on" : ""}`}
            onClick={() => setSort({ key: p.key, dir: p.dir })}>{p.label}</button>
        ))}
      </div>
      {shown.length === 0 ? <p className="muted small">Nothing matches these filters.</p> : (
        <div className="tablewrap inner">
          <table className="market">
            <thead><tr>
              <th>Coin</th>
              <Th k="price" label="Price" sort={sort} toggle={toggle} />
              <Th k="change24h" label="24 h" sort={sort} toggle={toggle} />
              <Th k="fundingApr" label="Funding / year" sort={sort} toggle={toggle} />
              <Th k="openInterestUsd" label="Open interest" sort={sort} toggle={toggle} />
              <Th k="volume24hUsd" label="Volume 24 h" sort={sort} toggle={toggle} />
            </tr></thead>
            <tbody>
              {list.map((r) => (
                <tr key={r.coin}>
                  <td><a href={r.url} target="_blank" rel="noopener noreferrer"><b>{r.coin}</b> ↗</a></td>
                  <td>{priceOf(r.price)}</td>
                  <td className={tone(r.change24h)}>{pct(r.change24h)}</td>
                  <td className={r.fundingApr > 0 ? "up" : r.fundingApr < 0 ? "down" : ""}>{pct(r.fundingApr)}</td>
                  <td>{compact(r.openInterestUsd)}</td>
                  <td>{compact(r.volume24hUsd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {shown.length > 12 && !all && <button type="button" className="link" onClick={() => setAll(true)}>Show all {shown.length}</button>}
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
  return (
    <>
      {o.mood && <Mood m={o.mood} />}
      <Pools title="On-chain pools" rows={o.trending} empty="Nothing to show right now." defaultSort={{ key: "volume24h", dir: "desc" }}
        note="The most traded pools on Ethereum, Base and Arbitrum in the last 24 hours, with at least $50K of liquidity. Click a token to check an idea about it." />
      <Pools title="Fresh pools" rows={o.fresh} empty="No new pools with real trading yet." defaultSort={{ key: "ageHours", dir: "asc" }}
        note="Newly created pools that already trade. This is the riskiest part of the market: many of these tokens disappear within days. Check the contract before anything else." />
      {o.futures && o.futures.length > 0 && <Futures rows={o.futures} />}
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
