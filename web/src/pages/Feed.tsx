import { useCallback, useEffect, useState } from "react";
import { api, type Me, type Trade, type Wallet } from "../api";
import { ago, fmt, fmtUsd, fullDate, short } from "../format";

const SIDE = { buy: ["Купил", "buy"], sell: ["Продал", "sell"], swap: ["Обмен", "swap"] } as const;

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
        <h2>Лента сделок</h2>
        <span className="muted small">{updated ? `обновлено ${ago(updated)}, каждые 10 с` : ""}</span>
      </div>
      <div className="filters">
        <select value={chain} onChange={(e) => setChain(e.target.value)} aria-label="Сеть">
          <option value="">Все сети</option>
          {me.chains.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <select value={side} onChange={(e) => setSide(e.target.value)} aria-label="Действие">
          <option value="">Все действия</option>
          <option value="buy">Покупки</option>
          <option value="sell">Продажи</option>
          <option value="swap">Обмены</option>
        </select>
        <select value={wallet} onChange={(e) => setWallet(e.target.value)} aria-label="Кошелёк">
          <option value="">Все кошельки</option>
          {wallets.map((w) => <option key={w.address} value={w.address}>{w.name}</option>)}
        </select>
        <input type="number" min="0" inputMode="decimal" placeholder="от $" value={minUsd}
          onChange={(e) => setMinUsd(e.target.value)} aria-label="Минимальная сумма в долларах" />
      </div>
      {error && <p className="error">{error}</p>}
      {trades === null ? (
        <p className="muted">Загрузка…</p>
      ) : trades.length === 0 ? (
        <div className="card empty">
          <p>Пока нет сделок.</p>
          <p className="muted">
            {wallets.length === 0
              ? <>Добавь кошельки на вкладке <a href="#/wallets">«Кошельки»</a>: сделки появятся здесь, как только они что-то купят или продадут.</>
              : "Покажутся новые сделки добавленных кошельков. Старые, до добавления, не загружаются."}
          </p>
        </div>
      ) : (
        <>
          <div className="tablewrap">
            <table className="cards">
              <thead>
                <tr><th>Время</th><th>Кошелёк</th><th>Действие</th><th>Токен</th><th className="num">Количество</th><th>Цена сделки</th><th className="num">$</th><th /></tr>
              </thead>
              <tbody>
                {trades.map((t) => {
                  const [label, cls] = SIDE[t.side];
                  const native = t.token === "native";
                  return (
                    <tr key={t.id}>
                      <td data-label="Время" title={fullDate(t.ts)}>{ago(t.ts)}</td>
                      <td data-label="Кошелёк"><span><b>{t.walletName}</b> <span className="chip">{chainName(t.chain)}</span></span></td>
                      <td data-label="Действие"><span className={`badge ${cls}`}>{label}</span></td>
                      <td data-label="Токен">
                        <span>
                          {native ? t.symbol : <a href={`#/token/${t.token}`} title={t.token}>{t.symbol}</a>}
                          {!native && <span className="muted small mono tokaddr"> {short(t.token)}</span>}
                        </span>
                      </td>
                      <td data-label="Количество" className="num mono">{fmt(t.amount)}</td>
                      <td data-label="Цена сделки" className="mono">{t.side === "swap" ? "за " : t.side === "sell" ? "получил " : "за "}{fmt(t.quoteAmount)} {t.quoteSymbol}</td>
                      <td data-label="$" className="num mono">{t.usd === null ? "—" : fmtUsd(t.usd)}</td>
                      <td data-label="Транзакция"><a href={`${explorer(t.chain)}/tx/${t.tx}`} target="_blank" rel="noopener noreferrer" title="Открыть транзакцию">открыть ↗</a></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {trades.length >= limit && limit < 500 && (
            <button className="ghost more" onClick={() => setLimit(limit + 100)}>Показать ещё</button>
          )}
        </>
      )}
    </section>
  );
}
