// Анонимные посетители сайта: без регистрации. Браузер получает случайную сессию, список кошельков
// привязан к ней. Id таких пользователей отрицательные, чтобы не пересекаться с id чатов Telegram.
// Секрет сессии хранится только в виде хеша.
import { createHash, randomBytes, randomInt } from "node:crypto";
import { botConfig } from "./config.js";
import { db } from "./db.js";
import { bumpWallets } from "./service.js";

export const SESSION_TTL = 180 * 86_400_000;
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

export const visitorCount = () =>
  (db.prepare("SELECT COUNT(*) AS n FROM users WHERE id < 0").get() as { n: number }).n;

export function createVisitor(): { sessionId: string; userId: number } {
  const now = Date.now();
  let userId = 0;
  for (let i = 0; i < 5 && !userId; i++) {
    const id = -randomInt(1, 2 ** 40);
    const r = db.prepare("INSERT OR IGNORE INTO users (id, min_usd, created_at) VALUES (?, ?, ?)").run(id, botConfig.defaultMinUsd, now);
    if (r.changes) userId = id;
  }
  if (!userId) throw new Error("не удалось создать посетителя");
  const sessionId = randomBytes(32).toString("base64url");
  db.prepare("INSERT INTO sessions VALUES (?, ?, ?, ?)").run(sha(sessionId), userId, now, now + SESSION_TTL);
  return { sessionId, userId };
}

export function sessionUser(sessionId: string): number | null {
  const row = db.prepare("SELECT user_id FROM sessions WHERE hash = ? AND expires_at > ?").get(sha(sessionId), Date.now()) as
    | { user_id: number }
    | undefined;
  return row?.user_id ?? null;
}

// Каждый заход продлевает сессию: список живёт, пока человек пользуется сайтом.
export const renewSession = (sessionId: string) =>
  void db.prepare("UPDATE sessions SET expires_at = ? WHERE hash = ?").run(Date.now() + SESSION_TTL, sha(sessionId));

function purge(userId: number) {
  db.prepare("DELETE FROM outbox WHERE user_id = ?").run(userId);
  db.prepare("DELETE FROM wallets WHERE user_id = ?").run(userId);
  db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
  db.prepare("DELETE FROM users WHERE id = ?").run(userId);
}

// Человек сам удаляет свои данные.
export function deleteVisitor(userId: number) {
  if (userId >= 0) return;
  purge(userId);
  bumpWallets();
}

// Просроченные сессии и посетители, у которых не осталось ни одной сессии.
export function cleanupVisitors() {
  db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(Date.now());
  const gone = db.prepare("SELECT id FROM users WHERE id < 0 AND id NOT IN (SELECT user_id FROM sessions)").all() as { id: number }[];
  gone.forEach((u) => purge(u.id));
  if (gone.length) {
    bumpWallets();
    console.log(`[web] удалено посетителей без сессии: ${gone.length}`);
  }
}
