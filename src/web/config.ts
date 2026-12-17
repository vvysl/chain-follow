import "dotenv/config";

export const webConfig = {
  port: Number(process.env.WEB_PORT) || 3000,
  // По умолчанию слушаем только этот компьютер. Для доступа извне — туннель или обратный прокси (см. README).
  host: process.env.WEB_HOST ?? "127.0.0.1",
  // Публичный адрес сайта, например https://wallets.example.com. С https куки получают флаг Secure.
  publicUrl: process.env.WEB_PUBLIC_URL ?? "",
  // Включать только если перед сервером стоит свой прокси (Cloudflare, nginx): ему верим про адрес клиента.
  trustProxy: process.env.WEB_TRUST_PROXY === "1",
  // Потолок числа анонимных посетителей, чтобы база не разрасталась от мусорных сессий.
  maxVisitors: Number(process.env.WEB_MAX_VISITORS) || 5000,
  staticDir: process.env.WEB_STATIC_DIR ?? "web/dist",
};
