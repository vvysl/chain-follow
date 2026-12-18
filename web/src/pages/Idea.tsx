import { type FormEvent, useEffect, useRef, useState } from "react";
import { api, askAssistant, type Candidate, type ChatMessage, type Fact, type IdeaCheck, type PopularCoin, type Side } from "../api";
import { ago, fmt, fmtUsd, short } from "../format";

const STANCE = {
  for: { title: "Supports your idea", cls: "for" },
  against: { title: "Against your idea", cls: "against" },
  unknown: { title: "Unclear or unknown", cls: "unknown" },
} as const;

const pct = (n: number | null) => (n === null ? "—" : `${n > 0 ? "+" : ""}${n.toFixed(1)}%`);
const price = (n: number | null) => (n === null ? "—" : n >= 1 ? `$${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}` : `$${Number(n.toPrecision(4))}`);

// Адрес экрана: #/check/<сеть>/<токен>/<buy|sell>. Его можно скопировать и открыть снова.
export function IdeaPage({ args, ai }: { args: string[]; ai: boolean }) {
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
      {result && <Result r={result} ai={ai} />}
    </section>
  );
}

function Result({ r, ai }: { r: IdeaCheck; ai: boolean }) {
  const groups = (["for", "against", "unknown"] as const).map((s) => ({ s, facts: r.facts.filter((f) => f.stance === s) }));
  const m = r.market, c = r.contract, a = r.activity, info = r.about;
  const links = info ? ([["Website", info.website], ["X", info.twitter], ["Telegram", info.telegram], ["Discord", info.discord]] as const)
    .filter(([, url]) => url) : [];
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
            {links.map(([label, url]) => <span key={label}> · <a href={url} target="_blank" rel="noopener noreferrer nofollow">{label} ↗</a></span>)}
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
      {r.unavailable.length > 0 && <p className="muted small">Not available right now: {r.unavailable.join(", ")}.</p>}

      {ai && <Assistant r={r} />}

      <Wider r={r} />

      {a && <BigTrades a={a} chain={r.token.chain} symbol={r.token.symbol} />}

      <div className="card">
        <h3>News</h3>
        {r.news.length === 0 ? (
          <p className="muted small">No headlines about {r.token.symbol} in the last 7 days from Cointelegraph, Decrypt or The Block.</p>
        ) : (
          <ul className="news">
            {r.news.map((n) => (
              <li key={n.url}>
                <a href={n.url} target="_blank" rel="noopener noreferrer">{n.title}</a>
                <span className="muted small">{n.source} · {ago(n.ts)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="idea-grid">
        <div className="card">
          <h3>Market</h3>
          {!m ? <p className="muted small">No trading pools found.</p> : (
            <dl className="kv">
              <dt>Liquidity in pools</dt><dd className="mono">{fmtUsd(m.liquidityUsd)}</dd>
              <dt>Volume 24 h</dt><dd className="mono">{fmtUsd(m.volume24h)}</dd>
              {a && a.volume1h > 0 && <><dt>Volume last hour</dt><dd className="mono">{fmtUsd(a.volume1h)} <span className="muted">({((a.volume1h * 24) / Math.max(a.volume24h, 1)).toFixed(1)}× usual)</span></dd></>}
              <dt>Change 1 h / 6 h / 24 h</dt><dd className="mono">{pct(m.change.h1)} / {pct(m.change.h6)} / {pct(m.change.h24)}</dd>
              {a && a.buyers24h + a.sellers24h > 0
                ? <><dt>People 24 h</dt><dd className="mono">{a.buyers24h} buyers · {a.sellers24h} sellers</dd></>
                : <><dt>Trades 24 h</dt><dd className="mono">{m.buys24h} buys · {m.sells24h} sells</dd></>}
              {m.fdv !== null && <><dt>Fully diluted value</dt><dd className="mono">{fmtUsd(m.fdv)}</dd></>}
              {m.firstPoolAt !== null && <><dt>First pool</dt><dd>{ago(m.firstPoolAt)}</dd></>}
            </dl>
          )}
        </div>
        <div className="card">
          <h3>Contract and holders</h3>
          {!c ? <p className="muted small">Security scan not available.</p> : (
            <dl className="kv">
              <dt>Honeypot</dt><dd>{yesNo(c.honeypot, true)}</dd>
              <dt>Buy / sell tax</dt><dd className="mono">{c.buyTax === null ? "—" : `${c.buyTax.toFixed(1)}%`} / {c.sellTax === null ? "—" : `${c.sellTax.toFixed(1)}%`}</dd>
              <dt>Owner</dt><dd>{c.owner === "none" ? "none (renounced)" : c.owner === "present" ? "has an owner" : <span className="muted">unknown</span>}</dd>
              <dt>Mintable</dt><dd>{yesNo(c.mintable, true)}</dd>
              <dt>Holders</dt><dd className="mono">{c.holders === null ? "—" : fmt(c.holders)}</dd>
            </dl>
          )}
          {info?.holders && info.holders.top10 !== null && <HolderBar h={info.holders} />}
          <p className="muted small">Scan by GoPlus, holders by GeckoTerminal. Exchanges and pools count as holders.</p>
        </div>
      </div>

      {info && (info.description || info.categories.length > 0) && (
        <div className="card">
          <h3>About</h3>
          {info.categories.length > 0 && <p>{info.categories.map((x) => <span key={x} className="chip tag">{x}</span>)}</p>}
          {info.description && <p className="muted small">{info.description}{info.description.length >= 400 ? "…" : ""}</p>}
          <p className="muted small">Written by the project, not checked by us.</p>
        </div>
      )}

      <div className="card">
        <h3>Your wallets</h3>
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
      </div>
      <p className="muted small">
        Checked {ago(r.checkedAt)}. Data from DexScreener, GeckoTerminal, GoPlus, CoinGecko, Hyperliquid, alternative.me and news feeds. We do not see centralized exchange orders or OTC deals.
        This is information, not advice: the decision is yours.
      </p>
    </>
  );
}

// Крупные сделки за сутки: кто, сколько, в какую сторону. Отправителя можно сразу добавить в свои кошельки.
function BigTrades({ a, chain, symbol }: { a: NonNullable<IdeaCheck["activity"]>; chain: string; symbol: string }) {
  const [trades, setTrades] = useState(a.bigTrades);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [side, setSide] = useState<"all" | "buy" | "sell">("all");
  const explorer = { eth: "https://etherscan.io", base: "https://basescan.org", arb: "https://arbiscan.io" }[chain] ?? "";

  const follow = async (wallet: string) => {
    setBusy(wallet);
    setError("");
    try {
      await api("/api/wallets", { method: "POST", body: { address: wallet, name: `${symbol} trader ${wallet.slice(2, 6)}` } });
      setTrades((list) => list.map((t) => (t.wallet === wallet ? { ...t, following: true } : t)));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  };

  const shown = trades.filter((t) => side === "all" || t.side === side);
  // Кошелёк, который за сутки и покупал, и продавал крупно, чаще всего бот или маркет-мейкер, а не чьё-то мнение о монете.
  const both = new Set(trades.filter((t) => trades.some((x) => x.wallet === t.wallet && x.side !== t.side)).map((t) => t.wallet));
  return (
    <div className="card">
      <div className="exhead">
        <div>
          <h3>Big trades, 24 h</h3>
          <p className="muted small">
            Latest trades over {fmtUsd(a.bigOver)} in the largest pool: {fmtUsd(a.bigBuyUsd)} bought, {fmtUsd(a.bigSellUsd)} sold
            {a.botTrades > 0 ? `, without ${a.botTrades} trades by likely bots.` : "."}
          </p>
        </div>
        <div className="seg small-seg" role="group" aria-label="Filter">
          {(["all", "buy", "sell"] as const).map((x) => (
            <button key={x} type="button" className={side === x ? `on ${x === "all" ? "" : x}` : ""} onClick={() => setSide(x)}>
              {x === "all" ? "All" : x === "buy" ? "Buys" : "Sells"}
            </button>
          ))}
        </div>
      </div>
      {error && <p className="error">{error}</p>}
      {shown.length === 0 ? <p className="muted small">No big trades in the last 24 hours.</p> : (
        <div className="tablewrap">
          <table className="cards">
            <thead><tr><th>When</th><th>Side</th><th className="num">Size</th><th>Wallet</th><th></th></tr></thead>
            <tbody>
              {shown.map((t) => (
                <tr key={`${t.tx}${t.side}`}>
                  <td data-label="When">{ago(t.ts)}</td>
                  <td data-label="Side"><span className={`badge ${t.side}`}>{t.side === "buy" ? "bought" : "sold"}</span></td>
                  <td data-label="Size" className="num mono">{fmtUsd(t.usd)}{t.amount ? <span className="muted"> · {fmt(t.amount)} {symbol}</span> : null}</td>
                  <td data-label="Wallet">
                    <span>
                      {t.walletName && <b>{t.walletName} </b>}
                      <a className="mono" href={`${explorer}/address/${t.wallet}`} target="_blank" rel="noopener noreferrer">{short(t.wallet)}</a>
                      {" "}<a className="muted small" href={`${explorer}/tx/${t.tx}`} target="_blank" rel="noopener noreferrer">tx ↗</a>
                      {both.has(t.wallet) && <span className="chip tag" title="This wallet both bought and sold big in 24 h">buys and sells · likely a bot</span>}
                    </span>
                  </td>
                  <td className="actions">
                    {t.following ? <span className="ok small">Following ✓</span> : (
                      <button className="ghost" disabled={busy === t.wallet} onClick={() => follow(t.wallet)}>Follow</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="muted small">The wallet is who sent the transaction. Sometimes it is a trading bot, not a person.</p>
    </div>
  );
}

// Кто держит монету: десять крупнейших, следующие двадцать, ещё двадцать и все остальные.
function HolderBar({ h }: { h: NonNullable<NonNullable<IdeaCheck["about"]>["holders"]> }) {
  const parts = [
    { label: "Top 10", v: h.top10, cls: "h1" }, { label: "11–30", v: h.r11to30, cls: "h2" },
    { label: "31–50", v: h.r31to50, cls: "h3" }, { label: "Everyone else", v: h.rest, cls: "h4" },
  ].filter((p) => p.v !== null && p.v > 0) as { label: string; v: number; cls: string }[];
  if (!parts.length) return null;
  return (
    <div className="holders">
      <div className="hbar" role="img" aria-label={parts.map((p) => `${p.label} ${p.v.toFixed(0)}%`).join(", ")}>
        {parts.map((p) => <span key={p.label} className={p.cls} style={{ width: `${p.v}%` }} />)}
      </div>
      <div className="hlegend small">
        {parts.map((p) => <span key={p.label}><i className={p.cls} />{p.label} {p.v.toFixed(0)}%</span>)}
      </div>
    </div>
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

type SortKey = "liquidity" | "volume" | "change" | "age";
const SORTS: { key: SortKey; label: string }[] = [
  { key: "liquidity", label: "Liquidity" }, { key: "volume", label: "Volume 24 h" },
  { key: "change", label: "Price change 24 h" }, { key: "age", label: "Age" },
];
const sortValue = (c: Candidate, k: SortKey) =>
  k === "liquidity" ? c.liquidityUsd : k === "volume" ? c.volume24h : k === "change" ? c.change24h : c.createdAt ?? null; // по убыванию времени создания — сначала новые

// Известные монеты и токены с заметной ликвидностью видны сразу; остальное (чаще всего копии) под кнопкой.
function PickList({ candidates, showAll, onShowAll, onPick }: {
  candidates: Candidate[]; showAll: boolean; onShowAll: () => void; onPick: (c: Candidate) => void;
}) {
  const [sort, setSort] = useState<SortKey | "">("");
  const [desc, setDesc] = useState(true);
  // Есть известные монеты: показываем только их. Нет: те, у кого заметная ликвидность.
  const anyKnown = candidates.some((c) => c.verified);
  const main = candidates.filter((c) => (anyKnown ? c.verified : (c.liquidityUsd ?? 0) >= 100_000));
  const hidden = candidates.filter((c) => !main.includes(c));
  let shown = showAll || main.length === 0 ? candidates : main;
  if (sort) {
    // Пустые значения всегда в конце, в какую бы сторону ни сортировали.
    shown = [...shown].sort((a, b) => {
      const x = sortValue(a, sort), y = sortValue(b, sort);
      if (x === null || x === undefined) return 1;
      if (y === null || y === undefined) return -1;
      return desc ? y - x : x - y;
    });
  }
  return (
    <div className="card">
      <div className="exhead">
        <h3>Which token do you mean?</h3>
        <div className="sortbar">
          <select value={sort} onChange={(e) => setSort(e.target.value as SortKey | "")} aria-label="Sort by">
            <option value="">Best match</option>
            {SORTS.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
          </select>
          <button type="button" className="ghost" disabled={!sort} onClick={() => setDesc(!desc)} title="Change direction">
            {sort === "age" ? (desc ? "Newest first" : "Oldest first") : desc ? "High → low" : "Low → high"}
          </button>
        </div>
      </div>
      <ul className="picks">
        {shown.map((c) => (
          <li key={`${c.chain}${c.address}`}>
            <button className="pick" onClick={() => onPick(c)}>
              <span className="pick-name">
                <b>{c.symbol}</b> <span className="muted">{c.name}</span> <span className="chip">{c.chainName}</span>
                {c.verified && <span className="chip known" title="Address from our list of well-known tokens">known ✓</span>}
                <span className="mono muted small"> {short(c.address)}</span>
              </span>
              <span className="pick-stats small">
                <span><span className="muted">liq</span> {c.liquidityUsd === null ? "—" : fmtUsd(c.liquidityUsd)}</span>
                <span><span className="muted">vol</span> {c.volume24h == null ? "—" : fmtUsd(c.volume24h)}</span>
                <span className={c.change24h == null ? "muted" : c.change24h >= 0 ? "ok" : "error"}>{c.change24h == null ? "—" : pct(c.change24h)}</span>
                <span className="muted">{c.createdAt ? ago(c.createdAt) : ""}</span>
              </span>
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

// Цена за 90 дней и данные шире одного пула: CoinGecko, фьючерсы, настроение всего рынка.
function Wider({ r }: { r: IdeaCheck }) {
  const p = r.profile, h = r.history, f = r.perp, mood = r.mood;
  if (!p && !h && !f && !mood) return null;
  return (
    <div className="idea-grid">
      <div className="card">
        <h3>Price, 90 days</h3>
        {h ? <Spark closes={h.closes} /> : <p className="muted small">No price history for this token.</p>}
        <dl className="kv">
          <dt>Change 7 d / 30 d</dt>
          <dd className="mono">{pct(p?.change7d ?? h?.change7d ?? null)} / {pct(p?.change30d ?? h?.change30d ?? null)}</dd>
          {p?.change1y != null && <><dt>Change 1 year</dt><dd className="mono">{pct(p.change1y)}</dd></>}
          {h && <><dt>90-day range</dt><dd className="mono">{price(h.low90)} – {price(h.high90)}</dd></>}
          {p?.ath != null && <><dt>All-time high</dt><dd className="mono">{price(p.ath)}{p.fromAth !== null && <span className="muted"> ({pct(p.fromAth)} from it{p.athDate ? `, ${new Date(p.athDate).toLocaleDateString("en-US", { month: "short", year: "numeric" })}` : ""})</span>}</dd></>}
        </dl>
      </div>
      <div className="card">
        <h3>Wider picture</h3>
        <dl className="kv">
          {p?.rank != null && <><dt>Market cap rank</dt><dd className="mono">#{p.rank}</dd></>}
          {p?.marketCap != null && <><dt>Market cap</dt><dd className="mono">{fmtUsd(p.marketCap)}</dd></>}
          {p?.marketCap && p.fdv ? <><dt>In circulation</dt><dd className="mono">{Math.min(100, Math.round((p.marketCap / p.fdv) * 100))}% of all coins</dd></> : null}
          {p?.watchers != null && <><dt>Watchlists on CoinGecko</dt><dd className="mono">{fmt(p.watchers)}</dd></>}
          {f && <><dt>Futures funding</dt><dd className="mono">{f.fundingApr > 0 ? "+" : ""}{f.fundingApr.toFixed(1)}% a year <span className="muted">({f.fundingApr >= 0 ? "longs pay" : "shorts pay"})</span></dd></>}
          {f && <><dt>Futures open interest</dt><dd className="mono">{fmtUsd(f.openInterestUsd)}</dd></>}
          {mood && <><dt>Whole market mood</dt><dd>{mood.label} <span className="mono muted">{mood.value}/100{mood.weekAgo !== null ? `, week ago ${mood.weekAgo}` : ""}</span></dd></>}
        </dl>
        {!p && !f && <p className="muted small">This token is not listed on CoinGecko and has no futures market.</p>}
        <p className="muted small">
          {p && <><a href={p.url} target="_blank" rel="noopener noreferrer">CoinGecko ↗</a> · </>}
          {f && <><a href={f.url} target="_blank" rel="noopener noreferrer">Hyperliquid {f.coin} ↗</a> · </>}
          Mood is the Fear and Greed index by alternative.me.
        </p>
      </div>
    </div>
  );
}

function Spark({ closes }: { closes: [number, number][] }) {
  const w = 600, h = 120;
  const ys = closes.map(([, c]) => c), lo = Math.min(...ys), hi = Math.max(...ys), span = hi - lo || hi || 1;
  const t0 = closes[0]![0], t1 = closes[closes.length - 1]![0], dt = t1 - t0 || 1;
  const pts = closes.map(([t, c]) => `${(((t - t0) / dt) * w).toFixed(1)},${(h - 4 - ((c - lo) / span) * (h - 8)).toFixed(1)}`).join(" ");
  const up = ys[ys.length - 1]! >= ys[0]!;
  return (
    <svg className={`spark ${up ? "up" : "down"}`} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" role="img"
      aria-label={`Price over ${closes.length} days, ${up ? "up" : "down"} overall`}>
      <polyline points={pts} fill="none" strokeWidth="2" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

const SUGGESTIONS = [
  "Explain the risks in simple words",
  "What do the big trades tell me?",
  "What would prove my idea wrong?",
  "Sum it all up in 3 points",
];

// Ассистент: отвечает на вопросы по фактам этой проверки. Разговор живёт, пока открыта эта монета.
function Assistant({ r }: { r: IdeaCheck }) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const abort = useRef<AbortController | null>(null);
  const end = useRef<HTMLDivElement | null>(null);

  useEffect(() => () => abort.current?.abort(), []);
  useEffect(() => { if (messages.length) end.current?.scrollIntoView({ block: "nearest" }); }, [messages]);

  const send = async (q: string) => {
    const question = q.trim().slice(0, 1500);
    if (!question || busy) return;
    const history: ChatMessage[] = [...messages, { role: "user", content: question }];
    setMessages([...history, { role: "assistant", content: "" }]);
    setInput("");
    setError("");
    setBusy(true);
    const ctrl = new AbortController();
    abort.current = ctrl;
    let answer = "";
    try {
      await askAssistant({ chain: r.token.chain, token: r.token.address, side: r.side, messages: history.slice(-12) }, (t) => {
        answer += t;
        setMessages([...history, { role: "assistant", content: answer }]);
      }, ctrl.signal);
      if (!answer) throw new Error("No answer this time. Try again.");
    } catch (e) {
      if (ctrl.signal.aborted) return;
      setError((e as Error).message);
      // Неудачный вопрос убираем из истории, чтобы его можно было задать снова.
      setMessages(answer ? [...history, { role: "assistant", content: answer }] : messages);
      if (!answer) setInput(question);
    } finally {
      if (!ctrl.signal.aborted) setBusy(false);
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void send(input);
  };

  return (
    <div className="card assistant">
      <h3>Ask about this {r.side === "buy" ? "buy" : "sell"} idea</h3>
      {messages.length === 0 ? (
        <>
          <p className="muted small">The assistant reads every fact on this page and answers in plain words, in your language. It explains, it does not decide for you.</p>
          <div className="popular">
            {SUGGESTIONS.map((s) => <button type="button" key={s} className="chipbtn" onClick={() => void send(s)} disabled={busy}>{s}</button>)}
          </div>
        </>
      ) : (
        <div className="chat" aria-live="polite">
          {messages.map((m, i) => (
            <div key={i} className={`msg ${m.role}`}>
              {m.content || <span className="muted">Thinking…</span>}
            </div>
          ))}
          <div ref={end} />
        </div>
      )}
      {error && <p className="error">{error}</p>}
      <form className="form" onSubmit={submit}>
        <input value={input} onChange={(e) => setInput(e.target.value)} maxLength={1500} aria-label="Your question"
          placeholder={messages.length ? "Ask a follow-up" : "Or ask your own question"} />
        <button className="btn" type="submit" disabled={busy || !input.trim()}>{busy ? "…" : "Ask"}</button>
      </form>
      <p className="muted small">Answers come from Claude by Anthropic and can be wrong. Check the facts above before you act.</p>
    </div>
  );
}
