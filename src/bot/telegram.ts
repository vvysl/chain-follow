// Минимальный клиент Telegram Bot API.
import { botConfig } from "./config.js";

export class TelegramError extends Error {
  constructor(public code: number, message: string, public retryAfter?: number) {
    super(message);
  }
}

export async function tg<T = any>(method: string, params: object = {}, timeoutMs = 20_000): Promise<T> {
  let body: any;
  try {
    const res = await fetch(`${botConfig.apiBase}/bot${botConfig.token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(timeoutMs),
    });
    body = await res.json();
  } catch (e) {
    throw new TelegramError(0, `нет связи с Telegram (${(e as Error).name})`); // адрес с токеном в журнал не попадает
  }
  if (!body.ok) throw new TelegramError(body.error_code, body.description, body.parameters?.retry_after);
  return body.result;
}

export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export const send = (chat: number, text: string, extra: object = {}) =>
  tg("sendMessage", { chat_id: chat, text, parse_mode: "HTML", link_preview_options: { is_disabled: true }, ...extra });
