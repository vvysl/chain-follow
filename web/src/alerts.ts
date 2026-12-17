import { useCallback, useEffect, useRef, useState } from "react";
import { api, type Trade } from "./api";
import { fmt, fmtUsd } from "./format";

const KEY = "cf_alerts";
const supported = typeof Notification !== "undefined";

// Уведомления браузера работают, пока сайт открыт во вкладке (в фоне тоже). Без сервера пушей и без регистрации.
export function useBrowserAlerts() {
  const [on, setOn] = useState(() => supported && Notification.permission === "granted" && localStorage.getItem(KEY) === "1");
  const lastId = useRef<number | null>(null);

  const enable = useCallback(async () => {
    if (!supported) return "Your browser does not support notifications.";
    const p = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
    if (p !== "granted") return "Notifications are blocked. Allow them for this site in your browser settings.";
    localStorage.setItem(KEY, "1");
    setOn(true);
    return "";
  }, []);
  const disable = useCallback(() => {
    localStorage.setItem(KEY, "0");
    setOn(false);
  }, []);

  useEffect(() => {
    if (!on) { lastId.current = null; return; }
    const tick = async () => {
      try {
        const { trades } = await api<{ trades: Trade[] }>("/api/feed?limit=20");
        const top = trades[0]?.id ?? 0;
        if (lastId.current === null) { lastId.current = top; return; }
        const fresh = trades.filter((t) => t.id > lastId.current!).reverse();
        lastId.current = Math.max(lastId.current, top);
        fresh.slice(0, 3).forEach((t) => {
          const verb = t.side === "sell" ? "sold" : t.side === "swap" ? "swapped" : "bought";
          new Notification(`${t.walletName} ${verb} ${t.symbol}`, {
            body: `${fmt(t.amount)} ${t.symbol} for ${fmt(t.quoteAmount)} ${t.quoteSymbol}` +
              (t.usd === null ? "" : ` ≈ ${fmtUsd(t.usd)}`),
            tag: `trade-${t.id}`,
          });
        });
        if (fresh.length > 3) new Notification(`${fresh.length - 3} more trades`, { body: "Open Chain Follow to see them.", tag: "more" });
      } catch { /* сеть моргнула: попробуем в следующий раз */ }
    };
    void tick();
    const t = setInterval(tick, 15_000);
    return () => clearInterval(t);
  }, [on]);

  return { on, supported, enable, disable };
}
