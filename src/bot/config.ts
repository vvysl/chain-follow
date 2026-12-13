import "dotenv/config";

const num = (v: string | undefined, d: number) => (v && Number.isFinite(Number(v)) ? Number(v) : d);

export const botConfig = {
  token: process.env.BOT_TOKEN ?? "",
  apiBase: process.env.TELEGRAM_API ?? "https://api.telegram.org", // другой адрес нужен только для тестов
  dbPath: process.env.BOT_DB_PATH ?? "data/bot.db",
  // Кому можно пользоваться ботом: id через запятую. Пусто — всем.
  allowedIds: (process.env.BOT_ALLOWED_IDS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
  maxWallets: num(process.env.BOT_MAX_WALLETS, 20),
  defaultMinUsd: num(process.env.BOT_MIN_USD, 100),
  groupQuietS: num(process.env.BOT_GROUP_SECONDS, 30), // столько ждём продолжения серии сделок
  groupMaxS: 120,
};
