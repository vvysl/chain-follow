import { type FormEvent, useState } from "react";
import { api, type Me } from "../api";
import { fmtUsd } from "../format";

export function Settings({ me, onChange }: { me: Me; onChange: () => void }) {
  const [minUsd, setMinUsd] = useState(String(me.minUsd));
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setMessage("");
    setError("");
    try {
      await api("/api/settings", { method: "PUT", body: { minUsd: Number(minUsd) } });
      setMessage("Сохранено.");
      onChange();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <section>
      <div className="head"><h2>Настройки</h2></div>
      <form className="card" onSubmit={save}>
        <h3>Уведомления в Telegram</h3>
        <p className="muted">
          Бот пишет о сделках от этой суммы. Если сумму оценить нельзя (например, обмен двух малоизвестных токенов), он напишет в любом случае.
          Лента на сайте показывает все сделки, фильтр там свой.
        </p>
        <div className="form inline">
          <label>Минимум, $ <input type="number" min="0" step="any" inputMode="decimal" value={minUsd} onChange={(e) => setMinUsd(e.target.value)} /></label>
          <button className="btn" type="submit">Сохранить</button>
        </div>
        <p className="muted small">Сейчас: {fmtUsd(me.minUsd)}</p>
        {message && <p className="ok">{message}</p>}
        {error && <p className="error">{error}</p>}
      </form>
      <div className="card">
        <h3>Telegram-бот</h3>
        <p className="muted">Кошельки и настройки общие для сайта и бота. Команды бота: /add, /list, /remove, /min.</p>
        {me.bot && <a className="btn" href={`https://t.me/${me.bot}`} target="_blank" rel="noopener noreferrer">Открыть @{me.bot}</a>}
      </div>
    </section>
  );
}
