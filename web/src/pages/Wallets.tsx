import { type FormEvent, useCallback, useEffect, useState } from "react";
import { api, type Me, type Wallet } from "../api";
import { ago, fullDate, short } from "../format";

export function Wallets({ me }: { me: Me }) {
  const [wallets, setWallets] = useState<Wallet[] | null>(null);
  const [address, setAddress] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [copied, setCopied] = useState("");

  const load = useCallback(async () => {
    try {
      setWallets((await api<{ wallets: Wallet[] }>("/api/wallets")).wallets);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => void load(), [load]);

  const add = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    try {
      await api("/api/wallets", { method: "POST", body: { address: address.trim(), name } });
      setAddress("");
      setName("");
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const rename = async (w: Wallet) => {
    setEditing(null);
    if (draft.trim() === w.name) return;
    try {
      await api(`/api/wallets/${w.address}`, { method: "PATCH", body: { name: draft } });
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const remove = async (w: Wallet) => {
    if (!confirm(`Перестать следить за «${w.name}»?`)) return;
    try {
      await api(`/api/wallets/${w.address}`, { method: "DELETE" });
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const copy = async (a: string) => {
    await navigator.clipboard?.writeText(a).catch(() => {});
    setCopied(a);
    setTimeout(() => setCopied(""), 1500);
  };

  return (
    <section>
      <div className="head">
        <h2>Мои кошельки</h2>
        <span className="muted small">{wallets ? `${wallets.length} из ${me.maxWallets}` : ""}</span>
      </div>
      <form className="card form" onSubmit={add}>
        <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Адрес кошелька 0x…" spellCheck={false}
          className="mono" required aria-label="Адрес кошелька" />
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Имя (необязательно)" maxLength={40} aria-label="Имя" />
        <button className="btn" type="submit">Добавить</button>
      </form>
      <p className="muted small">Следим в Ethereum, Base и Arbitrum сразу. Один адрес работает во всех трёх сетях.</p>
      {error && <p className="error">{error}</p>}
      {wallets === null ? (
        <p className="muted">Загрузка…</p>
      ) : wallets.length === 0 ? (
        <div className="card empty"><p>Кошельков пока нет.</p><p className="muted">Вставь адрес выше. Сделки покажутся в ленте и придут в Telegram.</p></div>
      ) : (
        <div className="tablewrap">
          <table className="cards">
            <thead><tr><th>Имя</th><th>Адрес</th><th className="num">Сделок</th><th>Последняя</th><th /></tr></thead>
            <tbody>
              {wallets.map((w) => (
                <tr key={w.address}>
                  <td data-label="Имя">
                    {editing === w.address ? (
                      <input autoFocus value={draft} maxLength={40} onChange={(e) => setDraft(e.target.value)}
                        onBlur={() => rename(w)} onKeyDown={(e) => { if (e.key === "Enter") void rename(w); if (e.key === "Escape") setEditing(null); }}
                        aria-label="Новое имя" />
                    ) : (
                      <button className="link" onClick={() => { setEditing(w.address); setDraft(w.name); }} title="Переименовать">{w.name}</button>
                    )}
                  </td>
                  <td data-label="Адрес" className="mono" title={w.address}>{short(w.address)} <button className="link" onClick={() => copy(w.address)}>{copied === w.address ? "скопировано" : "копировать"}</button></td>
                  <td data-label="Сделок" className="num">{w.trades}</td>
                  <td data-label="Последняя" title={w.lastTs ? fullDate(w.lastTs) : ""}>{w.lastTs ? ago(w.lastTs) : "—"}</td>
                  <td className="right actions"><button className="ghost danger" onClick={() => remove(w)}>Удалить</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
