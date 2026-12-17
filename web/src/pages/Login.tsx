import { useEffect, useRef, useState } from "react";
import { api } from "../api";

type Pending = { token: string; url: string };

export function Login({ onDone }: { onDone: () => void }) {
  const [pending, setPending] = useState<Pending | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const timer = useRef<number>(0);

  const start = async () => {
    setBusy(true);
    setMessage("");
    try {
      const r = await api<Pending>("/api/auth/start", { method: "POST", body: {} });
      setPending(r);
      window.open(r.url, "_blank", "noopener");
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (!pending) return;
    const poll = async () => {
      try {
        const r = await api<{ status: string }>("/api/auth/poll", { method: "POST", body: { token: pending.token } });
        if (r.status === "ok") return onDone();
        if (r.status === "denied" || r.status === "expired") {
          setPending(null);
          setMessage(r.status === "denied" ? "Вход отклонён в Telegram." : "Время ожидания вышло. Попробуй ещё раз.");
          return;
        }
      } catch (e) {
        setMessage((e as Error).message);
      }
      timer.current = window.setTimeout(poll, 2000);
    };
    timer.current = window.setTimeout(poll, 2000);
    return () => clearTimeout(timer.current);
  }, [pending, onDone]);

  return (
    <div className="hero">
      <div className="logo big" />
      <h1>Wallet Intel</h1>
      <p className="lead">
        Следи за выбранными кошельками в Ethereum, Base и Arbitrum.
        Покупки и продажи — на сайте и в Telegram, с суммами и ссылками на транзакции.
      </p>
      {pending ? (
        <div className="card wait">
          <p>Открой Telegram и нажми <b>«Войти»</b> в чате с ботом. Эта страница обновится сама.</p>
          <a className="btn" href={pending.url} target="_blank" rel="noopener noreferrer">Открыть Telegram</a>
          <button className="ghost" onClick={() => setPending(null)}>Отмена</button>
        </div>
      ) : (
        <button className="btn big" onClick={start} disabled={busy}>Войти через Telegram</button>
      )}
      {message && <p className="error">{message}</p>}
      <ul className="points">
        <li>Без паролей: вход подтверждается в Telegram.</li>
        <li>Только факты из блокчейна, без советов и прогнозов.</li>
        <li>Кошельки и настройки общие для сайта и бота.</li>
      </ul>
    </div>
  );
}
