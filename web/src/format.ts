export const fmt = (n: number) => {
  const a = Math.abs(n);
  if (a >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (a >= 1000) return Math.round(n).toLocaleString("en-US");
  if (a >= 1) return String(Number(n.toFixed(2)));
  return a === 0 ? "0" : a < 1e-6 ? "<0.000001" : String(Number(n.toPrecision(3)));
};
export const fmtUsd = (n: number) => `$${n >= 1 || n === 0 ? Math.round(n).toLocaleString("en-US") : n.toFixed(2)}`;
export const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

export function ago(ts: number, now = Date.now()) {
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 60) return "только что";
  if (s < 3600) return `${Math.floor(s / 60)} мин назад`;
  if (s < 86_400) return `${Math.floor(s / 3600)} ч назад`;
  return `${Math.floor(s / 86_400)} дн назад`;
}
export const fullDate = (ts: number) => new Date(ts).toLocaleString("en-US");
