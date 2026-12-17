// Вход на сайт через бота. Сайт создаёт одноразовый код, человек подтверждает его в Telegram,
// после чего сайт получает сессию. Пароли и внешние сервисы не нужны.
import { createHash, randomBytes } from "node:crypto";
import { db } from "./db.js";

const LOGIN_TTL = 10 * 60_000;
export const SESSION_TTL = 30 * 86_400_000;
export const sha = (s: string) => createHash("sha256").update(s).digest("hex");

export type LoginInfo = { browser: string; ip: string; at: number };

export function startLogin(info: LoginInfo): string {
  const now = Date.now();
  db.prepare("DELETE FROM login_tokens WHERE created_at < ?").run(now - 3_600_000);
  db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(now);
  const token = randomBytes(16).toString("hex"); // 32 символа: помещается в параметр /start
  db.prepare("INSERT INTO login_tokens (hash, created_at, info) VALUES (?, ?, ?)").run(sha(token), now, JSON.stringify(info));
  return token;
}

export type LoginState =
  | { status: "new" | "denied" | "expired" }
  | { status: "ok"; sessionId: string; userId: number };

// Опрашивается браузером. Подтверждённый код обменивается на сессию ровно один раз.
export function checkLogin(token: string): LoginState {
  const hash = sha(token);
  const row = db.prepare("SELECT created_at, status, user_id FROM login_tokens WHERE hash = ?").get(hash) as
    | { created_at: number; status: string; user_id: number | null }
    | undefined;
  if (!row || Date.now() - row.created_at > LOGIN_TTL) return { status: "expired" };
  if (row.status === "denied") return { status: "denied" };
  if (row.status !== "confirmed" || row.user_id === null) return { status: "new" };
  const taken = db.prepare("DELETE FROM login_tokens WHERE hash = ?").run(hash);
  if (!taken.changes) return { status: "expired" }; // параллельный запрос уже забрал код
  const sessionId = randomBytes(32).toString("base64url");
  const now = Date.now();
  db.prepare("INSERT INTO sessions VALUES (?, ?, ?, ?)").run(sha(sessionId), row.user_id, now, now + SESSION_TTL);
  return { status: "ok", sessionId, userId: row.user_id };
}

export function sessionUser(sessionId: string): number | null {
  const row = db.prepare("SELECT user_id FROM sessions WHERE hash = ? AND expires_at > ?").get(sha(sessionId), Date.now()) as
    | { user_id: number }
    | undefined;
  return row?.user_id ?? null;
}
export const endSession = (sessionId: string) => void db.prepare("DELETE FROM sessions WHERE hash = ?").run(sha(sessionId));

// ---- сторона бота ----
export function pendingLogin(token: string): { hash: string; info: LoginInfo } | null {
  const hash = sha(token);
  const row = db.prepare("SELECT created_at, status, info FROM login_tokens WHERE hash = ?").get(hash) as
    | { created_at: number; status: string; info: string }
    | undefined;
  if (!row || row.status !== "new" || Date.now() - row.created_at > LOGIN_TTL) return null;
  return { hash, info: JSON.parse(row.info) as LoginInfo };
}

// В кнопке помещается только начало хеша: ищем по нему среди ещё не решённых входов.
export function decideLogin(hashPrefix: string, userId: number, ok: boolean): boolean {
  if (!/^[0-9a-f]{16,64}$/.test(hashPrefix)) return false;
  const r = db.prepare(`UPDATE login_tokens SET status = ?, user_id = ?
                        WHERE hash LIKE ? AND status = 'new' AND created_at > ?`)
    .run(ok ? "confirmed" : "denied", userId, `${hashPrefix}%`, Date.now() - LOGIN_TTL);
  return Number(r.changes) === 1;
}
