// Команды пользователя.
import { CHAINS, type Chain } from "./chains.js";
import { botConfig } from "./config.js";
import { db } from "./db.js";
import { fmt, fmtUsd } from "./notify.js";
import { pad, rpc } from "./rpc.js";
import { esc, send } from "./telegram.js";
import { tokenMeta } from "./trade.js";

type User = { id: number; min_usd: number };
type Wallet = { address: string; name: string };

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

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

function ensureUser(id: number): User {
  db.prepare(`INSERT INTO users (id, min_usd, created_at) VALUES (?, ?, ?)
              ON CONFLICT(id) DO UPDATE SET active = 1`).run(id, botConfig.defaultMinUsd, Date.now());
  return db.prepare("SELECT id, min_usd FROM users WHERE id = ?").get(id) as User;
}
const walletsOf = (id: number) =>
  db.prepare("SELECT address, name FROM wallets WHERE user_id = ? ORDER BY added_at").all(id) as Wallet[];

export async function onMessage(msg: any, walletsChanged: () => void) {
  if (msg.chat?.type !== "private" || typeof msg.text !== "string") return;
  const id = msg.chat.id as number;
  if (botConfig.allowedIds.length && !botConfig.allowedIds.includes(String(id))) {
    await send(id, `Бот пока закрыт. Твой id: <code>${id}</code>`);
    return;
  }
  const isNew = !db.prepare("SELECT 1 FROM users WHERE id = ? AND active = 1").get(id);
  const user = ensureUser(id);
  if (isNew) walletsChanged(); // вернулся после блокировки: его кошельки снова в слежке

  const [head = "", ...rest] = msg.text.trim().split(/\s+/);
  const command = head.toLowerCase().replace(/@.*$/, "");
  const arg = rest.join(" ");

  if (command === "/start" || command === "/help") return void (await send(id, HELP));
  if (command === "/add") return addWallet(user, rest[0] ?? "", rest.slice(1).join(" "), walletsChanged);
  if (command === "/list") return listWallets(user);
  if (command === "/remove") return removeWallet(user, arg, walletsChanged);
  if (command === "/min") return setMin(user, arg);
  if (ADDRESS.test(head)) return lookUp(user, head.toLowerCase());
  await send(id, "Не понял. Пришли адрес токена или посмотри /help");
}

async function addWallet(user: User, raw: string, name: string, changed: () => void) {
  if (!ADDRESS.test(raw)) {
    await send(user.id, "Нужен адрес, который начинается с 0x. Например:\n<code>/add 0x1234…abcd Кит 1</code>");
    return;
  }
  const address = raw.toLowerCase();
  const mine = walletsOf(user.id);
  const exists = mine.some((w) => w.address === address);
  if (!exists && mine.length >= botConfig.maxWallets) {
    await send(user.id, `Можно добавить до ${botConfig.maxWallets} кошельков. Удали ненужный: /list`);
    return;
  }
  const title = name.slice(0, 40) || mine.find((w) => w.address === address)?.name || short(address);
  if (mine.some((w) => w.address !== address && w.name.toLowerCase() === title.toLowerCase())) {
    await send(user.id, `Имя «${esc(title)}» уже занято другим кошельком.`);
    return;
  }
  db.prepare(`INSERT INTO wallets VALUES (?, ?, ?, ?)
              ON CONFLICT(user_id, address) DO UPDATE SET name = excluded.name`).run(user.id, address, title, Date.now());
  if (!exists) changed();
  await send(user.id, exists
    ? `Переименовал: <b>${esc(title)}</b>`
    : `Слежу за <b>${esc(title)}</b> в Ethereum, Base и Arbitrum.\nПишу о сделках от ${fmtUsd(user.min_usd)}, изменить: /min`);
}

async function listWallets(user: User) {
  const mine = walletsOf(user.id);
  if (!mine.length) return void (await send(user.id, "Пока пусто. Добавь кошелёк: /add адрес имя"));
  const lines = mine.map((w) => `<b>${esc(w.name)}</b>\n<code>${w.address}</code>`);
  await send(user.id, `Кошельков: ${mine.length} из ${botConfig.maxWallets}. Уведомления от ${fmtUsd(user.min_usd)}.\n\n${lines.join("\n")}`);
}

async function removeWallet(user: User, arg: string, changed: () => void) {
  const key = arg.toLowerCase();
  const found = walletsOf(user.id).find((w) => w.address === key || w.name.toLowerCase() === key);
  if (!found) return void (await send(user.id, "Не нашёл такой кошелёк. Посмотри имена: /list"));
  db.prepare("DELETE FROM wallets WHERE user_id = ? AND address = ?").run(user.id, found.address);
  changed();
  await send(user.id, `Больше не слежу за <b>${esc(found.name)}</b>`);
}

async function setMin(user: User, arg: string) {
  const n = Number(arg.replace(/[$\s,]/g, ""));
  if (!arg || !Number.isFinite(n) || n < 0) {
    return void (await send(user.id, `Сейчас пишу о сделках от ${fmtUsd(user.min_usd)}. Изменить: <code>/min 500</code>`));
  }
  db.prepare("UPDATE users SET min_usd = ? WHERE id = ?").run(n, user.id);
  await send(user.id, `Готово: пишу о сделках от ${fmtUsd(n)}. Если сумму оценить нельзя, напишу в любом случае.`);
}

// Адрес без команды: токен — показываем, что с ним у кошельков пользователя; иначе подсказываем /add.
async function lookUp(user: User, address: string) {
  const checks = await Promise.allSettled(CHAINS.map(async (chain) => ({ chain, meta: await tokenMeta(chain, address) })));
  const found = checks.flatMap((c) => (c.status === "fulfilled" && c.value.meta ? [{ chain: c.value.chain, meta: c.value.meta }] : []));
  const unavailable = CHAINS.filter((_, i) => checks[i]!.status === "rejected").map((c) => c.name);
  const note = unavailable.length ? `\n\nНе ответила сеть: ${unavailable.join(", ")}. Попробуй позже.` : "";
  if (!found.length) {
    await send(user.id, `Это не токен. Если это кошелёк, добавь его:\n<code>/add ${address} имя</code>${note}`);
    return;
  }
  const mine = walletsOf(user.id);
  if (!mine.length) return void (await send(user.id, "Сначала добавь кошельки: /add адрес имя"));
  const parts: string[] = [];
  for (const { chain, meta } of found) parts.push(await tokenReport(chain, address, meta, mine));
  await send(user.id, (parts.join("\n\n") + note).slice(0, 4000));
}

async function tokenReport(chain: Chain, token: string, meta: { symbol: string; decimals: number }, mine: Wallet[]) {
  const title = `<b>${esc(meta.symbol)}</b> · ${chain.name} · <a href="${chain.explorer}/token/${token}">обозреватель</a>`;
  const id = token === chain.wrapped ? "native" : token;
  let balances: (string | null)[];
  try {
    balances = await rpc(chain, mine.map((w) =>
      ["eth_call", [{ to: token, data: `0x70a08231${pad(w.address).slice(2)}` }, "latest"]] as [string, unknown[]]), true);
  } catch {
    balances = mine.map(() => null);
  }
  const query = db.prepare(`
    SELECT SUM(bought) AS bought, SUM(sold) AS sold, COUNT(*) AS n, TOTAL(bu) AS bu, TOTAL(su) AS su FROM (
      SELECT CASE WHEN side <> 'sell' THEN amount ELSE 0 END AS bought, CASE WHEN side = 'sell' THEN amount ELSE 0 END AS sold,
             CASE WHEN side <> 'sell' THEN usd END AS bu, CASE WHEN side = 'sell' THEN usd END AS su
      FROM trades WHERE chain = @chain AND wallet = @wallet AND token = @token
      UNION ALL
      SELECT CASE WHEN side = 'sell' THEN quote_amount ELSE 0 END, CASE WHEN side <> 'sell' THEN quote_amount ELSE 0 END,
             CASE WHEN side = 'sell' THEN usd END, CASE WHEN side <> 'sell' THEN usd END
      FROM trades WHERE chain = @chain AND wallet = @wallet AND quote_token = @token)`);

  const lines: string[] = [];
  let unknown = 0;
  mine.forEach((w, i) => {
    const raw = balances[i];
    const ok = raw && raw !== "0x";
    if (!ok) unknown++;
    const held = ok ? Number(BigInt(raw)) / 10 ** meta.decimals : 0;
    const t = query.get({ chain: chain.id, wallet: w.address, token: id }) as { bought: number; sold: number; n: number; bu: number; su: number };
    if (!held && !t.n) return;
    const facts = [
      ok ? `держит ${fmt(held)}` : "баланс неизвестен",
      t.bought ? `купил ${fmt(t.bought)}${t.bu ? ` (${fmtUsd(t.bu)})` : ""}` : "",
      t.sold ? `продал ${fmt(t.sold)}${t.su ? ` (${fmtUsd(t.su)})` : ""}` : "",
    ].filter(Boolean).join(", ");
    lines.push(`• <b>${esc(w.name)}</b>: ${facts}`);
  });
  const rest = mine.length - lines.length;
  return [
    title,
    ...(lines.length ? lines : ["Никто из твоих кошельков его не держит, сделок я не видел."]),
    lines.length && rest ? `Остальные ${rest}: ничего.` : "",
    unknown ? `Баланс не удалось узнать у кошельков: ${unknown}.` : "",
    "<i>Сделки — только с момента, как я начал следить за кошельком.</i>",
  ].filter(Boolean).join("\n");
}
