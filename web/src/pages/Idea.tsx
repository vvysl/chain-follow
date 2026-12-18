import { type FormEvent, useEffect, useState } from "react";
import { api, type Candidate, type Fact, type IdeaCheck, type PopularCoin, type Side } from "../api";
import { ago, fmt, fmtUsd, short } from "../format";

const STANCE = {
  for: { title: "Supports your idea", cls: "for" },
  against: { title: "Against your idea", cls: "against" },
  unknown: { title: "Unclear or unknown", cls: "unknown" },
} as const;

const pct = (n: number | null) => (n === null ? "—" : `${n > 0 ? "+" : ""}${n.toFixed(1)}%`);
const price = (n: number | null) => (n === null ? "—" : n >= 1 ? `$${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}` : `$${Number(n.toPrecision(4))}`);

// Адрес экрана: #/check/<сеть>/<токен>/<buy|sell>. Его можно скопировать и открыть снова.
export function IdeaPage({ args }: { args: string[] }) {
  const [chain = "", token = "", sideArg = "buy"] = args;
  const side: Side = sideArg === "sell" ? "sell" : "buy";
  const [query, setQuery] = useState(token);
  const [want, setWant] = useState<Side>(side);
  const [candidates, setCandidates] = useState<Candidate[] | null>(null);
  const [result, setResult] = useState<IdeaCheck | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [popular, setPopular] = useState<PopularCoin[]>([]);
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    api<{ popular: PopularCoin[] }>("/api/idea/popular").then((r) => setPopular(r.popular)).catch(() => {});
  }, []);

  useEffect(() => {
    setWant(side);
    if (!chain || !token) return;
    let live = true;
    setBusy(true);
    setError("");
    setResult(null);
    setCandidates(null);
    api<IdeaCheck>(`/api/idea?chain=${encodeURIComponent(chain)}&token=${encodeURIComponent(token)}&side=${side}`)
      .then((r) => live && setResult(r))
      .catch((e) => live && setError((e as Error).message))
      .finally(() => live && setBusy(false));
    return () => { live = false; };
  }, [chain, token, side]);

  const open = (c: { chain: string; address: string }, s: Side = want) => {
    location.hash = `#/check/${c.chain}/${c.address}/${s}`;
  };

  // Старые ссылки #/token/<адрес> приходят без сети: тогда сразу ищем адрес во всех сетях.
  useEffect(() => {
    if (!chain && token) void find(token);
  }, [chain, token]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void find(query);
  };

  const find = async (raw: string) => {
    const q = raw.trim();
    if (!q) return;
    setBusy(true);
    setError("");
    setCandidates(null);
    setShowAll(false);
    try {
      const { tokens } = await api<{ tokens: Candidate[] }>(`/api/idea/search?q=${encodeURIComponent(q)}`);
      if (tokens.length === 1) open(tokens[0]!);
      else setCandidates(tokens);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const switchSide = (s: Side) => {
    setWant(s);
    if (result) open({ chain: result.token.chain, address: result.token.address }, s);
  };

  return (
    <section>
      <div className="head"><h2>Check your idea</h2></div>
      <p className="muted">
        Tell us what you plan to do. We collect facts for and against it from the market, the token contract and the wallets you follow.
        You get facts, not a verdict.
      </p>
      <form className="card idea-form" onSubmit={submit}>
        <div className="seg" role="group" aria-label="Your idea">
          <button type="button" className={want === "buy" ? "on buy" : ""} onClick={() => switchSide("buy")}>I want to buy</button>
          <button type="button" className={want === "sell" ? "on sell" : ""} onClick={() => switchSide("sell")}>I want to sell</button>
        </div>
        <div className="form">
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Ticker, name or token address" spellCheck={false}
            aria-label="Token" required />
          <button className="btn" type="submit" disabled={busy}>{busy ? "Checking…" : "Check"}</button>
        </div>
        <div className="popular">
          <span className="muted small">Popular:</span>
          {popular.filter((p, i, a) => a.findIndex((x) => x.label === p.label) === i).map((p) => (
            <button type="button" key={p.id} className="chipbtn" onClick={() => open(p)} title={`${p.label}, ${p.note}`}>{p.label}</button>
          ))}
        </div>
        <p className="muted small">Or type a ticker, a name or a token address. Ethereum, Base and Arbitrum.</p>
      </form>

      {error && <p className="error">{error}</p>}

      {candidates && (candidates.length === 0 ? (
        <div className="card empty"><p>Nothing found on Ethereum, Base or Arbitrum. Try the token address.</p></div>
      ) : (
        <PickList candidates={candidates} showAll={showAll} onShowAll={() => setShowAll(true)} onPick={(c) => open(c)} />
      ))}

      {busy && chain && !result && <p className="muted">Collecting facts…</p>}
      {result && <Result r={result} />}
    </section>
  );
}

function Result({ r }: { r: IdeaCheck }) {
  const groups = (["for", "against", "unknown"] as const).map((s) => ({ s, facts: r.facts.filter((f) => f.stance === s) }));
  const m = r.market, c = r.contract;
  return (
    <>
      <div className="card idea-head">
        <div>
          <h3>
            {r.side === "buy" ? "Buy" : "Sell"} {r.token.symbol} <span className="chip">{r.token.chainName}</span>
          </h3>
          <p className="muted small">
            {r.token.name && <>{r.token.name} · </>}<span className="mono">{short(r.token.address)}</span> ·{" "}
            <a href={r.token.explorerUrl} target="_blank" rel="noopener noreferrer">explorer ↗</a>
            {r.token.dexUrl && <> · <a href={r.token.dexUrl} target="_blank" rel="noopener noreferrer">chart ↗</a></>}
          </p>
        </div>
        {m && (
          <div className="price">
            <b className="mono">{price(m.priceUsd)}</b>
            {m.change.h24 !== null && <span className={`small ${m.change.h24 >= 0 ? "ok" : "error"}`}>{pct(m.change.h24)} 24 h</span>}
          </div>
        )}
      </div>

      <div className="facts">
        {groups.map(({ s, facts }) => (
          <div key={s} className={`card factcol ${STANCE[s].cls}`}>
            <h3>{STANCE[s].title} <span className="muted">{facts.length}</span></h3>
            {facts.length === 0 ? <p className="muted small">Nothing here.</p> : (
              <ul>{facts.map((f, i) => <FactItem key={i} f={f} />)}</ul>
            )}
          </div>
        ))}
      </div>
      {r.unavailable.length > 0 && <p className="muted small">Not available right now: {r.unavailable.join(", ")}. Try again later.</p>}

      <div className="idea-grid">
        <div className="card">
          <h3>Market</h3>
          {!m ? <p className="muted small">No trading pools found.</p> : (
            <dl className="kv">
              <dt>Liquidity in pools</dt><dd className="mono">{fmtUsd(m.liquidityUsd)}</dd>
              <dt>Volume 24 h</dt><dd className="mono">{fmtUsd(m.volume24h)}</dd>
              <dt>Change 1 h / 6 h / 24 h</dt><dd className="mono">{pct(m.change.h1)} / {pct(m.change.h6)} / {pct(m.change.h24)}</dd>
              <dt>Trades 24 h</dt><dd className="mono">{m.buys24h} buys · {m.sells24h} sells</dd>
              {m.fdv !== null && <><dt>Fully diluted value</dt><dd className="mono">{fmtUsd(m.fdv)}</dd></>}
              {m.firstPoolAt !== null && <><dt>First pool</dt><dd>{ago(m.firstPoolAt)}</dd></>}
              <dt>Pools</dt><dd>{m.pools >= 30 ? "30+" : m.pools}{m.dex && <span className="muted"> · largest on {m.dex}</span>}</dd>
            </dl>
          )}
        </div>
        <div className="card">
          <h3>Contract</h3>
          {!c ? <p className="muted small">Security scan not available.</p> : (
            <dl className="kv">
              <dt>Honeypot</dt><dd>{yesNo(c.honeypot, true)}</dd>
              <dt>Buy / sell tax</dt><dd className="mono">{c.buyTax === null ? "—" : `${c.buyTax.toFixed(1)}%`} / {c.sellTax === null ? "—" : `${c.sellTax.toFixed(1)}%`}</dd>
              <dt>Owner</dt><dd>{c.owner === "none" ? "none (renounced)" : c.owner === "present" ? "has an owner" : <span className="muted">unknown</span>}</dd>
              <dt>Mintable</dt><dd>{yesNo(c.mintable, true)}</dd>
              <dt>Verified code</dt><dd>{yesNo(c.openSource, false)}</dd>
              <dt>Holders</dt><dd className="mono">{c.holders === null ? "—" : fmt(c.holders)}</dd>
              <dt>Top 10 holders</dt><dd className="mono">{c.top10Pct === null ? "—" : c.top10Pct < 0.1 ? "<0.1%" : `${c.top10Pct.toFixed(1)}%`}</dd>
              {c.poolPct !== null && <><dt>Largest contract holds</dt><dd className="mono">{c.poolPct.toFixed(1)}%</dd></>}
            </dl>
          )}
          <p className="muted small">Scan by GoPlus. Automated scans miss things.</p>
        </div>
      </div>

      <div className="card">
        <h3>Wallets</h3>
        {r.wallets.length === 0 ? (
          <p className="muted small">None of your wallets or the Explore wallets traded or hold this token.</p>
        ) : (
          <div className="tablewrap">
            <table className="cards">
              <thead><tr><th>Wallet</th><th className="num">Holds</th><th className="num">Bought 30 d</th><th className="num">Sold 30 d</th><th>Last trade</th></tr></thead>
              <tbody>
                {r.wallets.map((w) => (
                  <tr key={w.address}>
                    <td data-label="Wallet"><span><b>{w.name}</b> <span className="chip">{w.source === "yours" ? "yours" : "Explore"}</span></span></td>
                    <td data-label="Holds" className="num mono">{w.held === null ? "unknown" : fmt(w.held)}</td>
                    <td data-label="Bought 30 d" className="num mono">{w.buys ? `${w.buys}×${w.boughtUsd ? ` · ${fmtUsd(w.boughtUsd)}` : ""}` : "—"}</td>
                    <td data-label="Sold 30 d" className="num mono">{w.sells ? `${w.sells}×${w.soldUsd ? ` · ${fmtUsd(w.soldUsd)}` : ""}` : "—"}</td>
                    <td data-label="Last trade">{w.lastTs ? ago(w.lastTs) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="muted small">Your wallets count from the moment you added them. Add more on the <a href="#/wallets">Wallets</a> or <a href="#/explore">Explore</a> tab.</p>
      </div>
      <p className="muted small">Checked {ago(r.checkedAt)}. Market data by DexScreener. This is information, not advice: the decision is yours.</p>
    </>
  );
}

function FactItem({ f }: { f: Fact }) {
  return (
    <li>
      <b>{f.title}</b>
      <span className="muted small">{f.detail}</span>
    </li>
  );
}

// bad: какое значение «плохое» (true для honeypot, false для проверенного кода)
function yesNo(v: boolean | null, bad: boolean) {
  if (v === null) return <span className="muted">unknown</span>;
  return <span className={v === bad ? "error" : "ok"}>{v ? "yes" : "no"}</span>;
}

// Известные монеты и токены с заметной ликвидностью видны сразу; остальное (чаще всего копии) под кнопкой.
function PickList({ candidates, showAll, onShowAll, onPick }: {
  candidates: Candidate[]; showAll: boolean; onShowAll: () => void; onPick: (c: Candidate) => void;
}) {
  // Есть известные монеты: показываем только их. Нет: те, у кого заметная ликвидность.
  const anyKnown = candidates.some((c) => c.verified);
  const main = candidates.filter((c) => (anyKnown ? c.verified : (c.liquidityUsd ?? 0) >= 100_000));
  const hidden = candidates.filter((c) => !main.includes(c));
  const shown = showAll || main.length === 0 ? candidates : main;
  return (
    <div className="card">
      <h3>Which token do you mean?</h3>
      <ul className="picks">
        {shown.map((c) => (
          <li key={`${c.chain}${c.address}`}>
            <button className="pick" onClick={() => onPick(c)}>
              <b>{c.symbol}</b> <span className="muted">{c.name}</span> <span className="chip">{c.chainName}</span>
              {c.verified && <span className="chip known" title="Address from our list of well-known tokens">known ✓</span>}
              <span className="mono muted small"> {short(c.address)}</span>
              <span className="muted small right-end">{c.liquidityUsd === null ? "no pools found" : `liquidity ${fmtUsd(c.liquidityUsd)}`}</span>
            </button>
          </li>
        ))}
      </ul>
      {!showAll && main.length > 0 && hidden.length > 0 && (
        <button className="ghost more" onClick={onShowAll}>Show {hidden.length} small token{hidden.length === 1 ? "" : "s"} (often copies)</button>
      )}
      <p className="muted small">Many tokens copy famous names. Pick the one marked “known” unless you have an exact address.</p>
    </div>
  );
}
