// Уведомления: серия одинаковых сделок — одно сообщение.
import { chainById } from "./chains.js";
import { botConfig } from "./config.js";
import { db, type Trade } from "./db.js";
import { esc, send, TelegramError } from "./telegram.js";

type Row = Trade & { trade_id: number; user_id: number; queued_at: number; min_usd: number; name: string | null };

export const fmt = (n: number) => {
  const a = Math.abs(n);
  if (a >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (a >= 1000) return Math.round(n).toLocaleString("en-US");
  if (a >= 1) return String(Number(n.toFixed(2)));
  return a === 0 ? "0" : a < 1e-6 ? "<0.000001" : String(Number(n.toPrecision(3)));
};
export const fmtUsd = (n: number) => `$${n >= 1 || n === 0 ? Math.round(n).toLocaleString("en-US") : n.toFixed(2)}`;

export function tradeText(group: Trade[], walletName: string, now = Date.now()) {
  const t = group[0]!;
  const chain = chainById(t.chain);
  const sum = (f: (x: Trade) => number) => group.reduce((a, x) => a + f(x), 0);
  const usd = group.every((x) => x.usd !== null) ? sum((x) => x.usd!) : null;
  const main = `${fmt(sum((x) => x.amount))} ${esc(t.symbol)}`;
  const quote = `${fmt(sum((x) => x.quote_amount))} ${esc(t.quote_symbol)}`;
  const last = group.reduce((a, b) => (b.ts > a.ts ? b : a));

  const head = {
    buy: `🟢 <b>${esc(walletName)}</b> bought <b>${esc(t.symbol)}</b>`,
    sell: `🔴 <b>${esc(walletName)}</b> sold <b>${esc(t.symbol)}</b>`,
    swap: `🔄 <b>${esc(walletName)}</b> swapped <b>${esc(t.quote_symbol)}</b> for <b>${esc(t.symbol)}</b>`,
  }[t.side];
  const minutes = Math.round((now - last.ts) / 60_000);
  const details = [
    chain.name,
    group.length > 1 ? `${group.length} trades` : "",
    minutes >= 5 ? `${minutes} min ago` : "",
  ].filter(Boolean).join(" · ");
  const links = [
    `<a href="${chain.explorer}/tx/${last.tx}">transaction</a>`,
    t.token === "native" ? "" : `<a href="${chain.explorer}/token/${t.token}">token</a>`,
    `<a href="${chain.explorer}/address/${t.wallet}">wallet</a>`,
  ].filter(Boolean).join(" · ");
  return [
    head,
    `${main} for ${quote}${usd === null ? " (cannot estimate the $ value)" : ` ≈ ${fmtUsd(usd)}`}`,
    details,
    links,
    t.token === "native" ? "" : `<code>${t.token}</code>`,
  ].filter(Boolean).join("\n");
}

let busy = false;
let pausedUntil = 0;

export async function flushOutbox(now = Date.now()) {
  if (busy || now < pausedUntil) return;
  busy = true;
  try {
    const rows = db.prepare(`
      SELECT o.trade_id, o.user_id, o.queued_at, u.min_usd, w.name, t.*
      FROM outbox o JOIN trades t ON t.id = o.trade_id JOIN users u ON u.id = o.user_id
      LEFT JOIN wallets w ON w.user_id = o.user_id AND w.address = t.wallet
      ORDER BY o.queued_at`).all() as Row[];
    const groups = new Map<string, Row[]>();
    for (const r of rows) {
      const key = [r.user_id, r.chain, r.wallet, r.side, r.token, r.quote_token].join(":");
      const g = groups.get(key);
      if (g) g.push(r);
      else groups.set(key, [r]);
    }
    const drop = db.prepare("DELETE FROM outbox WHERE user_id = ? AND trade_id = ?");
    for (const g of groups.values()) {
      const quiet = now - g.at(-1)!.queued_at >= botConfig.groupQuietS * 1000;
      const long = now - g[0]!.queued_at >= botConfig.groupMaxS * 1000;
      if (!quiet && !long) continue;
      const { user_id, min_usd, name } = g[0]!;
      const usd = g.every((r) => r.usd !== null) ? g.reduce((a, r) => a + r.usd!, 0) : null;
      // name === null: кошелёк успели удалить из избранного
      if (name !== null && (usd === null || usd >= min_usd)) {
        try {
          await send(user_id, tradeText(g, name));
        } catch (e) {
          const err = e as TelegramError;
          if (err.code === 403) {
            db.prepare("UPDATE users SET active = 0 WHERE id = ?").run(user_id); // заблокировал бота
            db.prepare("DELETE FROM outbox WHERE user_id = ?").run(user_id);
            continue;
          }
          console.error("[telegram] уведомление не ушло:", err.message);
          if (err.code !== 400) { // 400 — сообщение не примут никогда; остальное повторим позже
            pausedUntil = Date.now() + (err.retryAfter ?? 5) * 1000;
            return;
          }
        }
      }
      for (const r of g) drop.run(user_id, r.trade_id);
    }
  } finally {
    busy = false;
  }
}
