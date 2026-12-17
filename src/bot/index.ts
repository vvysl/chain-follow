// Telegram-бот: избранные кошельки и уведомления об их сделках. Запуск: npm run bot
import { CHAINS } from "./chains.js";
import { HINTS, onCallback, onMessage } from "./commands.js";
import { botConfig } from "./config.js";
import { db, watchedWallets } from "./db.js";
import { flushOutbox } from "./notify.js";
import { walletsVersion } from "./service.js";
import { esc, send, tg, TelegramError } from "./telegram.js";
import { Watcher } from "./watch.js";

if (!botConfig.token) {
  console.log("Нет BOT_TOKEN. Создай бота у @BotFather и впиши токен в файл .env: BOT_TOKEN=...");
  process.exit(1);
}

const muted = new Map<string, Set<string>>(CHAINS.map((c) => [c.id, new Set<string>()])); // слишком активные, до перезапуска
const watchers = CHAINS.map((chain) => ({
  chain,
  watcher: new Watcher(chain, (wallet) => {
    muted.get(chain.id)!.add(wallet);
    const owners = db.prepare("SELECT user_id, name FROM wallets WHERE address = ?").all(wallet) as { user_id: number; name: string }[];
    for (const o of owners) {
      send(o.user_id, `⏸ <b>${esc(o.name)}</b> makes more than 30 transactions a minute on ${chain.name}. It looks like an exchange or a contract, ` +
        `so I stopped following it on this network.`).catch((e) => console.error("[telegram]", e.message));
    }
  }),
}));
const listFor = (chain: string) => watchedWallets().filter((w) => !muted.get(chain)!.has(w));
let seenVersion = walletsVersion();
const walletsChanged = () => {
  seenVersion = walletsVersion();
  watchers.forEach(({ chain, watcher }) => watcher.setWallets(listFor(chain.id)));
};

const me = await tg<{ username: string }>("getMe").catch((e: TelegramError) => {
  console.log(e.code === 401 || e.code === 404 ? "Telegram не принял BOT_TOKEN: проверь его в .env" : e.message);
  process.exit(1);
});
await tg("setMyCommands", { commands: HINTS }).catch((e) => console.error("[telegram] меню команд:", e.message));
console.log(`[bot] @${me.username}, кошельков в слежке: ${watchedWallets().length}`);

for (const { chain, watcher } of watchers) watcher.start(listFor(chain.id));
// Сайт меняет списки кошельков в общей базе: подхватываем изменения.
setInterval(() => { if (walletsVersion() !== seenVersion) walletsChanged(); }, 3000);
setInterval(() => void flushOutbox().catch((e) => console.error("[notify]", e)), 5000);
setInterval(() => {
  const parts = watchers.map(({ chain, watcher: { stats: s } }) =>
    `${chain.name}: сделок ${s.trades}, не разобрано ${s.failed}, переподключений ${s.reconnects}`);
  console.log(`[stats] кошельков ${watchedWallets().length} | ${parts.join(" | ")}`);
}, 60_000);

const saved = db.prepare("SELECT value FROM state WHERE key = 'offset'").get() as { value: string } | undefined;
let offset = Number(saved?.value ?? 0);
for (;;) {
  try {
    const updates = await tg<any[]>("getUpdates", { offset, timeout: 25, allowed_updates: ["message", "callback_query"] }, 40_000);
    for (const u of updates) {
      offset = u.update_id + 1;
      db.prepare("INSERT OR REPLACE INTO state VALUES ('offset', ?)").run(String(offset));
      if (u.callback_query) await onCallback(u.callback_query).catch((e) => console.error("[bot] кнопка:", e.message));
      if (u.message) {
        await onMessage(u.message, walletsChanged).catch(async (e) => {
          console.error("[bot] команда:", e.message);
          await send(u.message.chat.id, "Something went wrong. Please try again in a minute.").catch(() => {});
        });
      }
    }
  } catch (e) {
    const err = e as TelegramError;
    console.error("[telegram]", err.message, err.code === 409 ? "— бот запущен где-то ещё, оставь один экземпляр" : "");
    await new Promise((r) => setTimeout(r, (err.retryAfter ?? 5) * 1000));
  }
}
