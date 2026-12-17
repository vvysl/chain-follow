// Команды пользователя: разбор сообщений и оформление ответов. Сама логика — в service.ts.
import { CHAINS } from "./chains.js";
import { botConfig } from "./config.js";
import { db } from "./db.js";
import { decideLogin, pendingLogin } from "./login.js";
import { fmt, fmtUsd } from "./notify.js";
import { ADDRESS, addWallet, ensureUser, isAllowed, lookupToken, removeWallet, setMinUsd, walletsOf, type TokenFact, type User } from "./service.js";
import { esc, send, tg } from "./telegram.js";

const HELP = `Я слежу за кошельками в сетях Ethereum, Base и Arbitrum и пишу, когда они покупают или продают.

<b>Команды</b>
/add адрес имя — добавить кошелёк
/list — мои кошельки
/remove имя или адрес — удалить
/min 500 — не писать о сделках меньше $500

Пришли адрес токена — покажу, что с ним делали твои кошельки.

Я показываю факты из блокчейна, а не советы. Решения и ответственность за сделки — на тебе.`;

export const HINTS = [
  { command: "add", description: "добавить кошелёк: /add адрес имя" },
  { command: "list", description: "мои кошельки" },
  { command: "remove", description: "удалить кошелёк" },
  { command: "min", description: "минимальная сумма уведомления в $" },
  { command: "help", description: "помощь" },
];

export async function onMessage(msg: any, walletsChanged: () => void) {
  if (msg.chat?.type !== "private" || typeof msg.text !== "string") return;
  const id = msg.chat.id as number;
  if (!isAllowed(id)) {
    await send(id, `Бот пока закрыт. Твой id: <code>${id}</code>`);
    return;
  }
  const isNew = !db.prepare("SELECT 1 FROM users WHERE id = ? AND active = 1").get(id);
  const user = ensureUser(id);
  if (isNew) walletsChanged(); // вернулся после блокировки: его кошельки снова в слежке

  const [head = "", ...rest] = msg.text.trim().split(/\s+/);
  const command = head.toLowerCase().replace(/@.*$/, "");
  const arg = rest.join(" ");

  if (command === "/start" && /^login_[0-9a-f]{32}$/.test(arg)) return offerLogin(id, arg.slice(6));
  if (command === "/start" || command === "/help") return void (await send(id, HELP));
  if (command === "/add") return add(user, rest[0] ?? "", rest.slice(1).join(" "), walletsChanged);
  if (command === "/list") return listWallets(user);
  if (command === "/remove") return remove(user, arg, walletsChanged);
  if (command === "/min") return setMin(user, arg);
  if (ADDRESS.test(head)) return lookUp(user, head.toLowerCase());
  await send(id, "Не понял. Пришли адрес токена или посмотри /help");
}

// ---- вход на сайт ----
async function offerLogin(chat: number, token: string) {
  const p = pendingLogin(token);
  if (!p) return void (await send(chat, "Эта ссылка для входа устарела. Начни вход на сайте заново."));
  const short = p.hash.slice(0, 24);
  await send(chat,
    `🔐 <b>Вход на сайт</b>\nБраузер: ${esc(p.info.browser)}\nАдрес: ${esc(p.info.ip)}\n\n` +
    `Подтверждай, только если ты сам только что нажал «Войти» на сайте. Если нет, откажись и никому не отправляй эту ссылку.`,
    { reply_markup: { inline_keyboard: [[
      { text: "✅ Войти", callback_data: `lg:ok:${short}` },
      { text: "🚫 Это не я", callback_data: `lg:no:${short}` },
    ]] } });
}

export async function onCallback(q: any) {
  const [kind, action, prefix = ""] = String(q.data ?? "").split(":");
  const chat = q.message?.chat?.id as number | undefined;
  if (kind !== "lg" || !chat || q.from?.id !== chat || !isAllowed(chat)) {
    return void (await tg("answerCallbackQuery", { callback_query_id: q.id }).catch(() => {}));
  }
  const ok = action === "ok";
  const done = decideLogin(prefix, chat, ok);
  await tg("answerCallbackQuery", { callback_query_id: q.id, text: done ? (ok ? "Готово" : "Отклонено") : "Ссылка устарела" }).catch(() => {});
  await tg("editMessageText", {
    chat_id: chat, message_id: q.message.message_id,
    text: !done ? "Эта ссылка для входа устарела." : ok ? "✅ Вход подтверждён. Возвращайся на сайт." : "🚫 Вход отклонён.",
  }).catch(() => {});
}

// ---- кошельки и настройки ----
async function add(user: User, raw: string, name: string, changed: () => void) {
  const r = addWallet(user.id, raw, name);
  if (!r.ok) return void (await send(user.id, esc(r.error) + (ADDRESS.test(raw) ? "" : "\nНапример:\n<code>/add 0x1234…abcd Кит 1</code>")));
  if (r.created) changed();
  await send(user.id, r.created
    ? `Слежу за <b>${esc(r.name)}</b> в Ethereum, Base и Arbitrum.\nПишу о сделках от ${fmtUsd(user.min_usd)}, изменить: /min`
    : `Переименовал: <b>${esc(r.name)}</b>`);
}

async function listWallets(user: User) {
  const mine = walletsOf(user.id);
  if (!mine.length) return void (await send(user.id, "Пока пусто. Добавь кошелёк: /add адрес имя"));
  const lines = mine.map((w) => `<b>${esc(w.name)}</b>\n<code>${w.address}</code>`);
  await send(user.id, `Кошельков: ${mine.length} из ${botConfig.maxWallets}. Уведомления от ${fmtUsd(user.min_usd)}.\n\n${lines.join("\n")}`);
}

async function remove(user: User, arg: string, changed: () => void) {
  const r = removeWallet(user.id, arg);
  if (!r.ok) return void (await send(user.id, "Не нашёл такой кошелёк. Посмотри имена: /list"));
  changed();
  await send(user.id, `Больше не слежу за <b>${esc(r.name)}</b>`);
}

async function setMin(user: User, arg: string) {
  const n = Number(arg.replace(/[$\s,]/g, ""));
  if (!arg || !Number.isFinite(n) || n < 0) {
    return void (await send(user.id, `Сейчас пишу о сделках от ${fmtUsd(user.min_usd)}. Изменить: <code>/min 500</code>`));
  }
  const r = setMinUsd(user.id, n);
  if (!r.ok) return void (await send(user.id, esc(r.error)));
  await send(user.id, `Готово: пишу о сделках от ${fmtUsd(n)}. Если сумму оценить нельзя, напишу в любом случае.`);
}

// Адрес без команды: токен — показываем, что с ним у кошельков пользователя; иначе подсказываем /add.
async function lookUp(user: User, address: string) {
  const mine = walletsOf(user.id);
  const { found, unavailable } = await lookupToken(address, mine);
  const note = unavailable.length ? `\n\nНе ответила сеть: ${unavailable.join(", ")}. Попробуй позже.` : "";
  if (!found.length) {
    return void (await send(user.id, unavailable.length === CHAINS.length
      ? `Не удалось проверить адрес.${note}`
      : `Это не токен. Если это кошелёк, добавь его:\n<code>/add ${address} имя</code>${note}`));
  }
  if (!mine.length) return void (await send(user.id, "Сначала добавь кошельки: /add адрес имя"));
  await send(user.id, (found.map(tokenReport).join("\n\n") + note).slice(0, 4000));
}

function tokenReport(t: TokenFact) {
  const lines = t.holders.map((h) => {
    const facts = [
      h.held === null ? "баланс неизвестен" : `держит ${fmt(h.held)}`,
      h.bought ? `купил ${fmt(h.bought)}${h.boughtUsd ? ` (${fmtUsd(h.boughtUsd)})` : ""}` : "",
      h.sold ? `продал ${fmt(h.sold)}${h.soldUsd ? ` (${fmtUsd(h.soldUsd)})` : ""}` : "",
    ].filter(Boolean).join(", ");
    return `• <b>${esc(h.name)}</b>: ${facts}`;
  });
  return [
    `<b>${esc(t.symbol)}</b> · ${t.chainName} · <a href="${t.explorerUrl}">обозреватель</a>`,
    ...(lines.length ? lines : ["Никто из твоих кошельков его не держит, сделок я не видел."]),
    lines.length && t.quiet ? `Остальные ${t.quiet}: ничего.` : "",
    t.unknown ? `Баланс не удалось узнать у кошельков: ${t.unknown}.` : "",
    "<i>Сделки — только с момента, как я начал следить за кошельком.</i>",
  ].filter(Boolean).join("\n");
}
