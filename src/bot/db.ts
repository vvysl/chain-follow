import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { botConfig } from "./config.js";

mkdirSync(dirname(botConfig.dbPath), { recursive: true });
export const db = new DatabaseSync(botConfig.dbPath);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 5000;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS users (
    id         INTEGER PRIMARY KEY,          -- id чата в Telegram
    min_usd    REAL NOT NULL,
    active     INTEGER NOT NULL DEFAULT 1,   -- 0: заблокировал бота
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS wallets (
    user_id  INTEGER NOT NULL REFERENCES users(id),
    address  TEXT NOT NULL,                  -- в нижнем регистре
    name     TEXT NOT NULL,
    added_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, address)
  );
  CREATE INDEX IF NOT EXISTS idx_wallets_address ON wallets(address);
  CREATE TABLE IF NOT EXISTS trades (
    id           INTEGER PRIMARY KEY,
    chain        TEXT NOT NULL,
    tx           TEXT NOT NULL,
    wallet       TEXT NOT NULL,
    side         TEXT NOT NULL,              -- buy | sell | swap
    token        TEXT NOT NULL,              -- что купил или продал; для swap — что получил
    symbol       TEXT NOT NULL,
    amount       REAL NOT NULL,
    quote_token  TEXT NOT NULL,              -- чем заплатил или что выручил
    quote_symbol TEXT NOT NULL,
    quote_amount REAL NOT NULL,
    usd          REAL,                       -- null: цену не знаем
    ts           INTEGER NOT NULL,           -- время блока, мс
    UNIQUE (chain, tx, wallet)
  );
  CREATE INDEX IF NOT EXISTS idx_trades_token ON trades(token, wallet);
  CREATE TABLE IF NOT EXISTS outbox (
    user_id  INTEGER NOT NULL,
    trade_id INTEGER NOT NULL,
    queued_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, trade_id)
  );
  CREATE TABLE IF NOT EXISTS token_meta (
    chain TEXT NOT NULL, address TEXT NOT NULL, symbol TEXT NOT NULL, decimals INTEGER NOT NULL,
    PRIMARY KEY (chain, address)
  );
  CREATE TABLE IF NOT EXISTS cursors (chain TEXT PRIMARY KEY, block INTEGER NOT NULL, at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT NOT NULL);

  -- вход на сайт через бота: одноразовый код → подтверждение в Telegram → сессия.
  -- Секреты хранятся только в виде хешей.
  CREATE TABLE IF NOT EXISTS login_tokens (
    hash       TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL,
    status     TEXT NOT NULL DEFAULT 'new',   -- new | confirmed | denied
    user_id    INTEGER,
    info       TEXT NOT NULL DEFAULT ''       -- браузер и адрес, откуда начат вход (показываем в Telegram)
  );
  CREATE TABLE IF NOT EXISTS sessions (
    hash       TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );
`);

export type Trade = {
  chain: string; tx: string; wallet: string; side: "buy" | "sell" | "swap";
  token: string; symbol: string; amount: number;
  quote_token: string; quote_symbol: string; quote_amount: number;
  usd: number | null; ts: number;
};

const putTrade = db.prepare(`
  INSERT OR IGNORE INTO trades (chain, tx, wallet, side, token, symbol, amount, quote_token, quote_symbol, quote_amount, usd, ts)
  VALUES (@chain, @tx, @wallet, @side, @token, @symbol, @amount, @quote_token, @quote_symbol, @quote_amount, @usd, @ts)`);
const putOutbox = db.prepare(`
  INSERT OR IGNORE INTO outbox (user_id, trade_id, queued_at)
  SELECT w.user_id, ?, ? FROM wallets w JOIN users u ON u.id = w.user_id
  WHERE w.address = ? AND u.active = 1 AND w.added_at <= ?`);

// Сделка и очередь её уведомлений пишутся вместе: перезапуск ничего не теряет и не дублирует.
export function saveTrade(t: Trade) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const r = putTrade.run(t);
    // +60 с: время блока может немного отставать от момента добавления
    if (r.changes) putOutbox.run(r.lastInsertRowid, Date.now(), t.wallet, t.ts + 60_000);
    db.exec("COMMIT");
    return Boolean(r.changes);
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

export const watchedWallets = () =>
  (db.prepare(`SELECT DISTINCT w.address FROM wallets w JOIN users u ON u.id = w.user_id
               WHERE u.active = 1 ORDER BY 1`).all() as { address: string }[]).map((r) => r.address);
