import { type FormEvent, useEffect, useState } from "react";
import { api, type TokenLookup } from "../api";
import { fmt, fmtUsd } from "../format";

export function TokenPage({ initial }: { initial: string }) {
  const [address, setAddress] = useState(initial);
  const [result, setResult] = useState<TokenLookup | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const check = async (a: string) => {
    setBusy(true);
    setError("");
    setResult(null);
    try {
      setResult(await api<TokenLookup>(`/api/token/${encodeURIComponent(a.trim())}`));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    if (initial) void check(initial);
  }, [initial]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    location.hash = `#/token/${address.trim()}`;
    if (address.trim() === initial) void check(address);
  };

  return (
    <section>
      <div className="head"><h2>Token check</h2></div>
      <p className="muted">Paste a token address to see which of your wallets hold it, bought it or sold it. We search all networks at once.</p>
      <form className="card form" onSubmit={submit}>
        <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Token address 0x…" spellCheck={false}
          className="mono" required aria-label="Token address" />
        <button className="btn" type="submit" disabled={busy}>{busy ? "Checking…" : "Check"}</button>
      </form>
      {error && <p className="error">{error}</p>}
      {result && result.found.length === 0 && (
        <div className="card empty">
          <p>{result.unavailable.length ? "Could not check this address." : "This is not a token."}</p>
          {result.unavailable.length > 0 && <p className="muted">Network did not respond: {result.unavailable.join(", ")}. Try again later.</p>}
        </div>
      )}
      {result && result.found.length > 0 && result.wallets === 0 && (
        <p className="muted">You have no wallets yet. Add some on the <a href="#/wallets">Wallets</a> tab.</p>
      )}
      {result?.found.map((t) => (
        <div className="card token" key={t.chain}>
          <h3>{t.symbol} <span className="chip">{t.chainName}</span> <a href={t.explorerUrl} target="_blank" rel="noopener noreferrer">explorer ↗</a></h3>
          {t.holders.length === 0 ? (
            <p className="muted">None of your wallets hold it and I have seen no trades.</p>
          ) : (
            <div className="tablewrap">
              <table>
                <thead><tr><th>Wallet</th><th className="num">Holds</th><th className="num">Bought</th><th className="num">Sold</th></tr></thead>
                <tbody>
                  {t.holders.map((h) => (
                    <tr key={h.address}>
                      <td><b>{h.name}</b></td>
                      <td className="num mono">{h.held === null ? "unknown" : fmt(h.held)}</td>
                      <td className="num mono">{h.bought ? <>{fmt(h.bought)}{h.boughtUsd ? <span className="muted"> ({fmtUsd(h.boughtUsd)})</span> : null}</> : "—"}</td>
                      <td className="num mono">{h.sold ? <>{fmt(h.sold)}{h.soldUsd ? <span className="muted"> ({fmtUsd(h.soldUsd)})</span> : null}</> : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {t.holders.length > 0 && t.quiet > 0 && <p className="muted small">The other {t.quiet}: nothing.</p>}
          {t.unknown > 0 && <p className="muted small">Could not read the balance of {t.unknown} wallet(s).</p>}
          <p className="muted small">Trades count only from the moment we started following the wallet.</p>
        </div>
      ))}
      {result && result.found.length > 0 && result.unavailable.length > 0 && (
        <p className="muted small">Network did not respond: {result.unavailable.join(", ")}. Try again later.</p>
      )}
    </section>
  );
}
