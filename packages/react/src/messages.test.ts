import assert from "node:assert/strict";
import test from "node:test";
import { latestMessageSeq, mergeMessages } from "./bubble/messages.js";
import type { SupportMessage } from "./types.js";

function message(id: string, createdAt: string, seq?: number): SupportMessage {
  return {
    id,
    conversationId: "cnv_1",
    role: "agent",
    body: id,
    attachments: [],
    createdAt,
    ...(seq === undefined ? {} : { seq }),
  };
}

const sameTime = "2026-04-16T12:00:00.000Z";

test("mergeMessages orders same-timestamp messages by seq, not id", () => {
  const merged = mergeMessages(
    [message("msg_z", sameTime, 1), message("msg_a", sameTime, 3)],
    [message("msg_m", sameTime, 2)],
  );
  assert.deepEqual(
    merged.map((item) => item.id),
    ["msg_z", "msg_m", "msg_a"],
  );
});

test("mergeMessages follows seq even when createdAt is out of order", () => {
  const merged = mergeMessages(
    [message("later-clock", "2026-04-16T12:00:00.000Z", 2)],
    [message("earlier-clock", "2026-04-16T12:00:05.000Z", 1)],
  );
  assert.deepEqual(
    merged.map((item) => item.id),
    ["earlier-clock", "later-clock"],
  );
});

test("latestMessageSeq is the highest seq the client already has", () => {
  assert.equal(
    latestMessageSeq([message("a", sameTime, 2), message("b", sameTime, 9), message("c", sameTime)]),
    9,
  );
  assert.equal(latestMessageSeq([message("a", sameTime), message("b", sameTime)]), undefined);
});

test("mergeMessages does not sort same-timestamp messages by id when seq is missing", () => {
  const merged = mergeMessages(
    [message("msg_z", sameTime), message("msg_a", sameTime)],
    [message("msg_m", sameTime)],
  );
  assert.deepEqual(
    merged.map((item) => item.id),
    ["msg_z", "msg_a", "msg_m"],
  );
});
