import { createHmac } from "node:crypto";
import type { SupportStore } from "./db.js";
import type { Conversation, Message, ServerSettings, WebhookEvent } from "./types.js";

export interface NotifyPayload {
  id: string;
  type: WebhookEvent;
  createdAt: string;
  data: {
    conversation: Conversation;
    message?: Message;
  };
}

export interface DeliveryResult {
  target: string;
  ok: boolean;
  status?: number;
  error?: string;
}

export interface DeliveryDeps {
  fetchImpl?: typeof fetch;
  now?: () => Date;
  /** Public origin of this desk, such as https://support.example.com. No trailing slash. */
  dashboardOrigin?: string;
  /** Called for each message a Telegram reply just stored, including a claim line. */
  onPosted?: (message: Message) => void;
}

const TELEGRAM_OFFSET_KEY = "telegram:offset";
/** Update ids already stored, still waiting behind an update we could not route. */
const TELEGRAM_HANDLED_KEY = "telegram:handled";
/** One getUpdates per store. A slow poll must not overlap the next one on the same offset. */
const telegramPolls = new WeakSet<SupportStore>();

export async function deliverEvent(
  store: SupportStore,
  settings: ServerSettings,
  event: NotifyPayload,
  deps: DeliveryDeps = {},
): Promise<DeliveryResult[]> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const results: DeliveryResult[] = [];

  for (const hook of settings.webhooks) {
    if (!hook.enabled) continue;
    if (hook.events.length > 0 && !hook.events.includes(event.type)) continue;
    const secret = store.webhookSecret(hook.id);
    results.push(await postWebhook(fetchImpl, hook.url, secret, event));
  }

  if (
    settings.telegram.enabled &&
    settings.telegram.botToken &&
    settings.telegram.chatId &&
    settings.telegram.notifyOn.includes(event.type)
  ) {
    results.push(
      await postTelegram(
        fetchImpl,
        settings.telegram.botToken,
        settings.telegram.chatId,
        formatTelegram(event, deps.dashboardOrigin),
      ),
    );
  }

  return results;
}

export function signBody(secret: string, body: string): string {
  return createHmac("sha256", secret).update(body).digest("hex");
}

async function postWebhook(
  fetchImpl: typeof fetch,
  url: string,
  secret: string | null,
  event: NotifyPayload,
): Promise<DeliveryResult> {
  const body = JSON.stringify(event);
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "user-agent": "open-support-bubble",
    "x-open-support-event": event.type,
  };
  if (secret) headers["x-open-support-signature"] = `sha256=${signBody(secret, body)}`;
  try {
    const response = await fetchImpl(url, { method: "POST", headers, body });
    const ok = response.status >= 200 && response.status < 300;
    return { target: url, ok, status: response.status, error: ok ? undefined : `HTTP ${response.status}` };
  } catch (error) {
    return { target: url, ok: false, error: error instanceof Error ? error.message : "Request failed" };
  }
}

/** Desk URL that opens this conversation. The id stays on its own line so a Telegram reply can still quote it. */
export function conversationLink(origin: string, conversationId: string): string {
  const base = origin.replace(/\/+$/, "");
  return `${base}/inbox/${encodeURIComponent(conversationId)}`;
}

export function formatTelegram(event: NotifyPayload, dashboardOrigin?: string): string {
  const who = event.data.conversation.visitorName || event.data.conversation.visitorEmail || "Visitor";
  const body = event.data.message?.body ?? "";
  const id = event.data.conversation.id;
  const link = dashboardOrigin ? conversationLink(dashboardOrigin, id) : "";
  if (event.type === "conversation.created") {
    return link ? `New conversation from ${who}\n${link}\n\n${id}` : `New conversation from ${who}\n${id}`;
  }
  const role = event.data.message?.role ?? "visitor";
  return `${who} (${role})\n${body}\n\nReply to this chat to respond.\n${id}`;
}

async function postTelegram(
  fetchImpl: typeof fetch,
  botToken: string,
  chatId: string,
  text: string,
): Promise<DeliveryResult> {
  const target = `telegram:${chatId}`;
  try {
    const response = await fetchImpl(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text: text.slice(0, 4000),
        disable_web_page_preview: true,
      }),
    });
    const payload = (await response.json().catch(() => ({}))) as { ok?: boolean; description?: string };
    return {
      target,
      ok: response.ok && payload.ok !== false,
      status: response.status,
      error: payload.ok === false ? payload.description : undefined,
    };
  } catch (error) {
    return { target, ok: false, error: error instanceof Error ? error.message : "Request failed" };
  }
}

export async function checkTelegram(
  botToken: string,
  chatId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<DeliveryResult> {
  return postTelegram(fetchImpl, botToken, chatId, "Open Support is connected. Replies in this chat are posted to the latest visitor.");
}

interface TelegramUpdate {
  update_id: number;
  message?: {
    text?: string;
    chat?: { id?: number | string };
    reply_to_message?: { text?: string };
  };
}

type TelegramDecision = "ignore" | "defer" | "post";

/**
 * Commands, other chats, and updates with no text are permanently ignorable.
 * A message in this chat that does not quote a known cnv_ id is left unacked.
 */
function classifyTelegramUpdate(
  update: TelegramUpdate,
  settings: ServerSettings,
  store: SupportStore,
): { decision: TelegramDecision; text?: string; conversationId?: string } {
  const text = update.message?.text?.trim();
  const chatId = update.message?.chat?.id != null ? String(update.message.chat.id) : "";
  if (!text || chatId !== settings.telegram.chatId || text.startsWith("/")) return { decision: "ignore" };
  const quoted = update.message?.reply_to_message?.text ?? "";
  const conversationId = quoted.match(/cnv_[a-f0-9]+/)?.[0];
  if (!conversationId || !store.getConversation(conversationId)) return { decision: "defer" };
  return { decision: "post", text, conversationId };
}

function readHandledUpdates(store: SupportStore): Set<number> {
  const raw = store.getSecret(TELEGRAM_HANDLED_KEY);
  if (!raw) return new Set();
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((id): id is number => Number.isInteger(id)));
  } catch {
    return new Set();
  }
}

function writeHandledUpdates(store: SupportStore, ids: Set<number>, offset: number): void {
  const pending = [...ids].filter((id) => id >= offset).sort((left, right) => left - right);
  if (pending.length === 0) store.deleteSecret(TELEGRAM_HANDLED_KEY);
  else store.setSecret(TELEGRAM_HANDLED_KEY, JSON.stringify(pending));
}

function reportPosted(message: Message, onPosted?: (message: Message) => void): void {
  try {
    onPosted?.(message);
  } catch (error) {
    console.error("[open-support] telegram reply fan-out failed", error);
  }
}

/** Claims an unassigned ticket, then stores the reply. Both new messages are reported. */
function postTelegramReply(
  store: SupportStore,
  conversationId: string,
  text: string,
  onPosted?: (message: Message) => void,
): boolean {
  const conversation = store.getConversation(conversationId);
  if (!conversation) return false;
  if (!conversation.assigneeId && !conversation.assigneeName) {
    const before = new Set(store.listMessages(conversationId).messages.map((message) => message.id));
    if (!store.assignConversation(conversationId, { id: null, name: "Telegram" })) return false;
    for (const message of store.listMessages(conversationId).messages) {
      if (!before.has(message.id)) reportPosted(message, onPosted);
    }
  }
  reportPosted(store.addMessage(conversationId, { role: "agent", body: text, agentName: "Telegram" }), onPosted);
  return true;
}

/**
 * Pulls Telegram replies into the conversation quoted in the message.
 * The offset moves only past handled replies and permanently ignorable updates.
 * A plain message in the bot chat stays unacked so a later reply is not dropped.
 */
export async function pollTelegram(store: SupportStore, settings: ServerSettings, deps: DeliveryDeps = {}): Promise<number> {
  if (telegramPolls.has(store)) return 0;
  telegramPolls.add(store);
  try {
    if (!settings.telegram.enabled || !settings.telegram.botToken || !settings.telegram.chatId) return 0;
    const fetchImpl = deps.fetchImpl ?? fetch;
    const storedOffset = Number(store.getSecret(TELEGRAM_OFFSET_KEY) ?? "0");
    const offset = Number.isFinite(storedOffset) && storedOffset > 0 ? storedOffset : 0;
    const response = await fetchImpl(
      `https://api.telegram.org/bot${settings.telegram.botToken}/getUpdates?timeout=0&offset=${offset}`,
    );
    if (!response.ok) return 0;
    const payload = (await response.json()) as { ok?: boolean; result?: TelegramUpdate[] };
    if (!payload.ok || !payload.result) return 0;

    const acked = readHandledUpdates(store);
    let handled = 0;
    for (const update of payload.result) {
      if (!Number.isInteger(update.update_id) || update.update_id < offset || acked.has(update.update_id)) continue;
      const { decision, text, conversationId } = classifyTelegramUpdate(update, settings, store);
      if (decision !== "post" || !text || !conversationId) continue;
      if (!postTelegramReply(store, conversationId, text, deps.onPosted)) continue;
      acked.add(update.update_id);
      handled += 1;
    }

    const sorted = [...payload.result].sort((left, right) => left.update_id - right.update_id);
    let next = offset;
    let started = false;
    for (const update of sorted) {
      if (!Number.isInteger(update.update_id) || update.update_id < next) continue;
      if (started && update.update_id !== next) break;
      if (!started && offset > 0 && update.update_id > offset) break;
      if (!acked.has(update.update_id) && classifyTelegramUpdate(update, settings, store).decision !== "ignore") break;
      next = update.update_id + 1;
      started = true;
      acked.delete(update.update_id);
    }
    if (next !== offset) store.setSecret(TELEGRAM_OFFSET_KEY, String(next));
    writeHandledUpdates(store, acked, next);
    return handled;
  } finally {
    telegramPolls.delete(store);
  }
}
