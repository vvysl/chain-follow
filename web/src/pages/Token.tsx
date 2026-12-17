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
      <div className="head"><h2>Проверка токена</h2></div>
      <p className="muted">Вставь адрес токена: покажу, кто из твоих кошельков его держит, покупал или продавал. Ищем сразу во всех сетях.</p>
      <form className="card form" onSubmit={submit}>
        <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Адрес токена 0x…" spellCheck={false}
          className="mono" required aria-label="Адрес токена" />
        <button className="btn" type="submit" disabled={busy}>{busy ? "Проверяю…" : "Проверить"}</button>
      </form>
      {error && <p className="error">{error}</p>}
      {result && result.found.length === 0 && (
        <div className="card empty">
          <p>{result.unavailable.length ? "Не удалось проверить адрес." : "Это не токен."}</p>
          {result.unavailable.length > 0 && <p className="muted">Не ответила сеть: {result.unavailable.join(", ")}. Попробуй позже.</p>}
        </div>
      )}
      {result && result.found.length > 0 && result.wallets === 0 && (
        <p className="muted">У тебя пока нет кошельков: добавь их на вкладке <a href="#/wallets">«Кошельки»</a>.</p>
      )}
      {result?.found.map((t) => (
        <div className="card token" key={t.chain}>
          <h3>{t.symbol} <span className="chip">{t.chainName}</span> <a href={t.explorerUrl} target="_blank" rel="noopener noreferrer">обозреватель ↗</a></h3>
          {t.holders.length === 0 ? (
            <p className="muted">Никто из твоих кошельков его не держит, сделок я не видел.</p>
          ) : (
            <div className="tablewrap">
              <table>
                <thead><tr><th>Кошелёк</th><th className="num">Держит</th><th className="num">Купил</th><th className="num">Продал</th></tr></thead>
                <tbody>
                  {t.holders.map((h) => (
                    <tr key={h.address}>
                      <td><b>{h.name}</b></td>
                      <td className="num mono">{h.held === null ? "неизвестно" : fmt(h.held)}</td>
                      <td className="num mono">{h.bought ? <>{fmt(h.bought)}{h.boughtUsd ? <span className="muted"> ({fmtUsd(h.boughtUsd)})</span> : null}</> : "—"}</td>
                      <td className="num mono">{h.sold ? <>{fmt(h.sold)}{h.soldUsd ? <span className="muted"> ({fmtUsd(h.soldUsd)})</span> : null}</> : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {t.holders.length > 0 && t.quiet > 0 && <p className="muted small">Остальные {t.quiet}: ничего.</p>}
          {t.unknown > 0 && <p className="muted small">Баланс не удалось узнать у кошельков: {t.unknown}.</p>}
          <p className="muted small">Сделки — только с момента, как я начал следить за кошельком.</p>
        </div>
      ))}
      {result && result.found.length > 0 && result.unavailable.length > 0 && (
        <p className="muted small">Не ответила сеть: {result.unavailable.join(", ")}. Попробуй позже.</p>
      )}
    </section>
  );
}
