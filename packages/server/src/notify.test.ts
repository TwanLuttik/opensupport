import assert from "node:assert/strict";
import test from "node:test";
import { SupportStore } from "./db.js";
import { conversationLink, deliverEvent, formatTelegram, pollTelegram, signBody } from "./notify.js";
import { defaultSettings } from "./settings.js";
import type { PublicConfig, ServerSettings } from "./types.js";

const widget: PublicConfig = {
  title: "Support",
  subtitle: "Hi",
  accentColor: "#111827",
  theme: {
    id: "ink",
    colors: {
      accent: "#111827",
      accentText: "#ffffff",
      header: "#111827",
      headerText: "#ffffff",
      panel: "#ffffff",
      canvas: "#f4f5f7",
      ink: "#16181d",
      muted: "#6d727c",
      agentBubble: "#ffffff",
      composer: "#ffffff",
    },
  },
  placeholder: "Write",
  greeting: "Hello",
};

function storeWithConversation() {
  const store = new SupportStore(":memory:");
  const created = store.createConversation({ visitorName: "Ada" }, "secret");
  const message = store.addMessage(created.conversation.id, { role: "visitor", body: "The button is broken" });
  return { store, created, message };
}

test("signs webhook bodies and skips disabled endpoints", async () => {
  const { store, created, message } = storeWithConversation();
  const calls: Array<{ url: string; headers: Headers; body: string }> = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), headers: new Headers(init?.headers), body: String(init?.body) });
    return new Response(null, { status: 204 });
  };
  const settings: ServerSettings = {
    ...defaultSettings(widget, "*"),
    webhooks: [
      { id: "wh_off", url: "https://hooks.example/off", events: [], enabled: false, createdAt: "t" },
      { id: "wh_on", url: "https://hooks.example/on", events: ["message.created"], enabled: true, createdAt: "t" },
    ],
  };
  store.setWebhookSecret("wh_on", "topsecret");
  const results = await deliverEvent(
    store,
    settings,
    {
      id: "evt_1",
      type: "message.created",
      createdAt: "t",
      data: { conversation: created.conversation, message },
    },
    { fetchImpl },
  );
  assert.equal(results.length, 1);
  assert.equal(results[0]?.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.url, "https://hooks.example/on");
  assert.equal(calls[0]?.headers.get("x-open-support-signature"), `sha256=${signBody("topsecret", calls[0]!.body)}`);
  store.close();
});

test("a new conversation telegram includes a link that opens that thread", () => {
  const { store, created, message } = storeWithConversation();
  const event = {
    id: "evt",
    type: "conversation.created" as const,
    createdAt: "t",
    data: { conversation: created.conversation, message },
  };
  const text = formatTelegram(event, "https://support.example.com/");
  assert.match(text, /New conversation from Ada/);
  const link = conversationLink("https://support.example.com", created.conversation.id);
  assert.ok(text.includes(`${link}\n\n${created.conversation.id}`));
  assert.equal(text.trim().endsWith(created.conversation.id), true);
  store.close();
});

test("telegram replies quote the conversation id and become agent messages", async () => {
  const { store, created } = storeWithConversation();
  store.assignConversation(created.conversation.id, { id: null, name: "Telegram" });
  store.setSecret("telegram:offset", "0");
  const settings = defaultSettings(widget, "*");
  settings.telegram = { enabled: true, botToken: "123:abc", chatId: "42", notifyOn: ["message.created"] };
  const fetchImpl: typeof fetch = async () =>
    new Response(
      JSON.stringify({
        ok: true,
        result: [
          {
            update_id: 7,
            message: {
              text: "On it",
              chat: { id: 42 },
              reply_to_message: { text: formatTelegram({
                id: "evt",
                type: "message.created",
                createdAt: "t",
                data: {
                  conversation: created.conversation,
                  message: { id: "m", conversationId: created.conversation.id, role: "visitor", body: "Hi", attachments: [], createdAt: "t" },
                },
              }) },
            },
          },
        ],
      }),
      { status: 200 },
    );
  const handled = await pollTelegram(store, settings, { fetchImpl });
  assert.equal(handled, 1);
  const messages = store.listMessages(created.conversation.id).messages;
  assert.equal(messages.at(-1)?.body, "On it");
  assert.equal(messages.at(-1)?.agentName, "Telegram");
  assert.equal(store.getSecret("telegram:offset"), "8");
  store.close();
});

function telegramSettings(): ServerSettings {
  const settings = defaultSettings(widget, "*");
  settings.telegram = { enabled: true, botToken: "123:abc", chatId: "42", notifyOn: ["message.created"] };
  return settings;
}

function quotedReply(conversationId: string, text: string, updateId: number) {
  return {
    update_id: updateId,
    message: {
      text,
      chat: { id: 42 },
      reply_to_message: { text: `Reply to this chat to respond.\n${conversationId}` },
    },
  };
}

test("a telegram reply to an unassigned conversation is posted and claims the ticket", async () => {
  const { store, created } = storeWithConversation();
  store.setSecret("telegram:offset", "0");
  const posted: string[] = [];
  const fetchImpl: typeof fetch = async () =>
    new Response(JSON.stringify({ ok: true, result: [quotedReply(created.conversation.id, "On it", 7)] }), { status: 200 });
  const handled = await pollTelegram(store, telegramSettings(), {
    fetchImpl,
    onPosted: (message) => posted.push(`${message.role}:${message.body}`),
  });
  assert.equal(handled, 1);
  const messages = store.listMessages(created.conversation.id).messages;
  assert.equal(messages.some((message) => message.role === "system" && message.body === "Telegram joined the conversation"), true);
  assert.equal(messages.at(-1)?.body, "On it");
  assert.equal(messages.at(-1)?.agentName, "Telegram");
  assert.equal(store.getConversation(created.conversation.id)?.assigneeName, "Telegram");
  assert.deepEqual(posted, ["system:Telegram joined the conversation", "agent:On it"]);
  assert.equal(store.getSecret("telegram:offset"), "8");
  store.close();
});

test("a plain bot-chat message is not acked and does not consume a reply in the same batch", async () => {
  // Offset advances only through a prefix of updates that were handled or are permanently ignorable.
  // Permanently ignorable: commands (text starting with /), messages from other chats, and updates with no text.
  // A plain message in the configured chat cannot be routed, so the offset stays on it.
  // A quoted reply after that plain message is still posted once. The next poll sees both again and must not duplicate the reply.
  const { store, created } = storeWithConversation();
  store.assignConversation(created.conversation.id, { id: null, name: "Sam" });
  const updates = [
    { update_id: 3, message: { text: "/start", chat: { id: 42 } } },
    { update_id: 4, message: { text: "other room", chat: { id: 99 } } },
    { update_id: 5, message: { text: "just saying hi", chat: { id: 42 } } },
    quotedReply(created.conversation.id, "On it", 6),
  ];
  const fetchImpl: typeof fetch = async (input) => {
    const offset = Number(new URL(String(input)).searchParams.get("offset") ?? "0");
    return new Response(JSON.stringify({ ok: true, result: updates.filter((update) => update.update_id >= offset) }), { status: 200 });
  };
  const first = await pollTelegram(store, telegramSettings(), { fetchImpl });
  assert.equal(first, 1);
  assert.equal(store.getSecret("telegram:offset"), "5");
  assert.equal(store.listMessages(created.conversation.id).messages.filter((message) => message.body === "On it").length, 1);
  const second = await pollTelegram(store, telegramSettings(), { fetchImpl });
  assert.equal(second, 0);
  assert.equal(store.getSecret("telegram:offset"), "5");
  assert.equal(store.listMessages(created.conversation.id).messages.filter((message) => message.body === "On it").length, 1);
  store.close();
});

test("a second concurrent telegram poll does not post the same reply twice", async () => {
  const { store, created } = storeWithConversation();
  store.assignConversation(created.conversation.id, { id: null, name: "Sam" });
  let started = 0;
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const fetchImpl: typeof fetch = async () => {
    started += 1;
    if (started === 1) await gate;
    return new Response(JSON.stringify({ ok: true, result: [quotedReply(created.conversation.id, "On it", 4)] }), { status: 200 });
  };
  const settings = telegramSettings();
  const first = pollTelegram(store, settings, { fetchImpl });
  const second = pollTelegram(store, settings, { fetchImpl });
  assert.equal(started, 1);
  release();
  const handled = await Promise.all([first, second]);
  assert.deepEqual(handled, [1, 0]);
  assert.equal(store.listMessages(created.conversation.id).messages.filter((message) => message.body === "On it").length, 1);
  store.close();
});
