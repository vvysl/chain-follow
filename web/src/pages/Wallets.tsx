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
    if (!confirm(`Stop following “${w.name}”?`)) return;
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
        <h2>My wallets</h2>
        <span className="muted small">{wallets ? `${wallets.length} of ${me.maxWallets}` : ""}</span>
      </div>
      <form className="card form" onSubmit={add}>
        <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Wallet address 0x…" spellCheck={false}
          className="mono" required aria-label="Wallet address" />
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name (optional)" maxLength={40} aria-label="Name" />
        <button className="btn" type="submit">Add</button>
      </form>
      <p className="muted small">We watch Ethereum, Base and Arbitrum at once. One address works on all three networks. Your list is saved in this browser.</p>
      {error && <p className="error">{error}</p>}
      {wallets === null ? (
        <p className="muted">Loading…</p>
      ) : wallets.length === 0 ? (
        <div className="card empty"><p>No wallets yet.</p><p className="muted">Paste an address above. Its trades will show up in the feed.</p></div>
      ) : (
        <div className="tablewrap">
          <table className="cards">
            <thead><tr><th>Name</th><th>Address</th><th className="num">Trades</th><th>Last trade</th><th /></tr></thead>
            <tbody>
              {wallets.map((w) => (
                <tr key={w.address}>
                  <td data-label="Name">
                    {editing === w.address ? (
                      <input autoFocus value={draft} maxLength={40} onChange={(e) => setDraft(e.target.value)}
                        onBlur={() => rename(w)} onKeyDown={(e) => { if (e.key === "Enter") void rename(w); if (e.key === "Escape") setEditing(null); }}
                        aria-label="New name" />
                    ) : (
                      <button className="link" onClick={() => { setEditing(w.address); setDraft(w.name); }} title="Rename">{w.name}</button>
                    )}
                  </td>
                  <td data-label="Address" className="mono" title={w.address}>{short(w.address)} <button className="link" onClick={() => copy(w.address)}>{copied === w.address ? "copied" : "copy"}</button></td>
                  <td data-label="Trades" className="num">{w.trades}</td>
                  <td data-label="Last trade" title={w.lastTs ? fullDate(w.lastTs) : ""}>{w.lastTs ? ago(w.lastTs) : "—"}</td>
                  <td className="right actions"><button className="ghost danger" onClick={() => remove(w)}>Remove</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
