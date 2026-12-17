// Команды пользователя: разбор сообщений и оформление ответов. Сама логика — в service.ts.
import { CHAINS } from "./chains.js";
import { botConfig } from "./config.js";
import { db } from "./db.js";
import { decideLogin, pendingLogin } from "./login.js";
import { fmt, fmtUsd } from "./notify.js";
import { ADDRESS, addWallet, ensureUser, isAllowed, lookupToken, removeWallet, setMinUsd, walletsOf, type TokenFact, type User } from "./service.js";
import { esc, send, tg } from "./telegram.js";

const HELP = `I watch the wallets you choose on Ethereum, Base and Arbitrum and message you when they buy or sell.

<b>Commands</b>
/add address name — follow a wallet
/list — my wallets
/remove name or address — stop following
/min 500 — skip trades smaller than $500

Send a token address and I will show what your wallets did with it.

I show facts from the blockchain, not advice. Decisions and their results are yours.`;

export const HINTS = [
  { command: "add", description: "follow a wallet: /add address name" },
  { command: "list", description: "my wallets" },
  { command: "remove", description: "stop following a wallet" },
  { command: "min", description: "minimum alert size in $" },
  { command: "help", description: "help" },
];

export async function onMessage(msg: any, walletsChanged: () => void) {
  if (msg.chat?.type !== "private" || typeof msg.text !== "string") return;
  const id = msg.chat.id as number;
  if (!isAllowed(id)) {
    await send(id, `This bot is private for now. Your id: <code>${id}</code>`);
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
  await send(id, "I did not get that. Send a token address or see /help");
}

// ---- вход на сайт ----
async function offerLogin(chat: number, token: string) {
  const p = pendingLogin(token);
  if (!p) return void (await send(chat, "This sign-in link has expired. Start again on the website."));
  const short = p.hash.slice(0, 24);
  await send(chat,
    `🔐 <b>Website sign-in</b>\nBrowser: ${esc(p.info.browser)}\nIP address: ${esc(p.info.ip)}\n\n` +
    `Confirm only if you just pressed “Sign in” on the website yourself. If not, decline and do not share this link with anyone.`,
    { reply_markup: { inline_keyboard: [[
      { text: "✅ Sign in", callback_data: `lg:ok:${short}` },
      { text: "🚫 Not me", callback_data: `lg:no:${short}` },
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
  await tg("answerCallbackQuery", { callback_query_id: q.id, text: done ? (ok ? "Done" : "Declined") : "Link expired" }).catch(() => {});
  await tg("editMessageText", {
    chat_id: chat, message_id: q.message.message_id,
    text: !done ? "This sign-in link has expired." : ok ? "✅ Signed in. Go back to the website." : "🚫 Sign-in declined.",
  }).catch(() => {});
}

// ---- кошельки и настройки ----
async function add(user: User, raw: string, name: string, changed: () => void) {
  const r = addWallet(user.id, raw, name);
  if (!r.ok) return void (await send(user.id, esc(r.error) + (ADDRESS.test(raw) ? "" : "\nFor example:\n<code>/add 0x1234…abcd Whale 1</code>")));
  if (r.created) changed();
  await send(user.id, r.created
    ? `Now following <b>${esc(r.name)}</b> on Ethereum, Base and Arbitrum.\nI will message you about trades from ${fmtUsd(user.min_usd)}, change it with /min`
    : `Renamed: <b>${esc(r.name)}</b>`);
}

async function listWallets(user: User) {
  const mine = walletsOf(user.id);
  if (!mine.length) return void (await send(user.id, "Nothing here yet. Follow a wallet: /add address name"));
  const lines = mine.map((w) => `<b>${esc(w.name)}</b>\n<code>${w.address}</code>`);
  await send(user.id, `Wallets: ${mine.length} of ${botConfig.maxWallets}. Alerts from ${fmtUsd(user.min_usd)}.\n\n${lines.join("\n")}`);
}

async function remove(user: User, arg: string, changed: () => void) {
  const r = removeWallet(user.id, arg);
  if (!r.ok) return void (await send(user.id, "I could not find that wallet. See the names with /list"));
  changed();
  await send(user.id, `No longer following <b>${esc(r.name)}</b>`);
}

async function setMin(user: User, arg: string) {
  const n = Number(arg.replace(/[$\s,]/g, ""));
  if (!arg || !Number.isFinite(n) || n < 0) {
    return void (await send(user.id, `I message you about trades from ${fmtUsd(user.min_usd)}. Change it: <code>/min 500</code>`));
  }
  const r = setMinUsd(user.id, n);
  if (!r.ok) return void (await send(user.id, esc(r.error)));
  await send(user.id, `Done: I will message you about trades from ${fmtUsd(n)}. If the size cannot be estimated, I will still message you.`);
}

// Адрес без команды: токен — показываем, что с ним у кошельков пользователя; иначе подсказываем /add.
async function lookUp(user: User, address: string) {
  const mine = walletsOf(user.id);
  const { found, unavailable } = await lookupToken(address, mine);
  const note = unavailable.length ? `\n\nNo answer from: ${unavailable.join(", ")}. Try again later.` : "";
  if (!found.length) {
    return void (await send(user.id, unavailable.length === CHAINS.length
      ? `Could not check this address.${note}`
      : `This is not a token. If it is a wallet, follow it:\n<code>/add ${address} name</code>${note}`));
  }
  if (!mine.length) return void (await send(user.id, "Follow some wallets first: /add address name"));
  await send(user.id, (found.map(tokenReport).join("\n\n") + note).slice(0, 4000));
}

function tokenReport(t: TokenFact) {
  const lines = t.holders.map((h) => {
    const facts = [
      h.held === null ? "balance unknown" : `holds ${fmt(h.held)}`,
      h.bought ? `bought ${fmt(h.bought)}${h.boughtUsd ? ` (${fmtUsd(h.boughtUsd)})` : ""}` : "",
      h.sold ? `sold ${fmt(h.sold)}${h.soldUsd ? ` (${fmtUsd(h.soldUsd)})` : ""}` : "",
    ].filter(Boolean).join(", ");
    return `• <b>${esc(h.name)}</b>: ${facts}`;
  });
  return [
    `<b>${esc(t.symbol)}</b> · ${t.chainName} · <a href="${t.explorerUrl}">explorer</a>`,
    ...(lines.length ? lines : ["None of your wallets hold it and I have seen no trades."]),
    lines.length && t.quiet ? `The other ${t.quiet}: nothing.` : "",
    t.unknown ? `Could not read the balance of ${t.unknown} wallet(s).` : "",
    "<i>Trades are counted only from the moment I started following a wallet.</i>",
  ].filter(Boolean).join("\n");
}
