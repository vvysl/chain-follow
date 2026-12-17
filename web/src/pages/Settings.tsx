import { useState } from "react";
import { api, type Me } from "../api";

type Alerts = { on: boolean; supported: boolean; enable: () => Promise<string>; disable: () => void };

export function Settings({ me, alerts, onReset }: { me: Me; alerts: Alerts; onReset: () => void }) {
  const [message, setMessage] = useState("");

  const toggle = async () => {
    if (alerts.on) return alerts.disable();
    setMessage(await alerts.enable());
  };

  const wipe = async () => {
    if (!confirm("Delete your wallet list and all data from this browser? This cannot be undone.")) return;
    await api("/api/me", { method: "DELETE" }).catch(() => {});
    onReset();
  };

  return (
    <section>
      <div className="head"><h2>Settings</h2></div>
      <div className="card">
        <h3>Browser alerts</h3>
        <p className="muted">
          Get a desktop or phone notification when one of your wallets trades. It works while Chain Follow is open in a browser tab,
          including in the background.
        </p>
        {alerts.supported ? (
          <button className="btn" onClick={toggle}>{alerts.on ? "Turn off alerts" : "Turn on alerts"}</button>
        ) : (
          <p className="muted">This browser does not support notifications.</p>
        )}
        {alerts.on && <p className="ok">Alerts are on in this browser.</p>}
        {message && <p className="error">{message}</p>}
      </div>
      <div className="card">
        <h3>Your list</h3>
        <p className="muted">
          There is no sign-up. Your wallets are saved in this browser. If you clear cookies or switch to another device, you will start with an empty list.
        </p>
        <button className="ghost danger" onClick={wipe}>Delete my data</button>
      </div>
      {me.bot && (
        <div className="card">
          <h3>Telegram bot</h3>
          <p className="muted">There is also a Telegram bot with its own wallet list. It is separate from this site for now.</p>
          <a className="btn" href={`https://t.me/${me.bot}`} target="_blank" rel="noopener noreferrer">Open @{me.bot}</a>
        </div>
      )}
    </section>
  );
}
