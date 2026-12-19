import assert from "node:assert/strict";
import test from "node:test";
import { AI_ADDRESS_CAP_MULTIPLIER, SlidingWindow, takeAiAllowance } from "./ratelimit.js";

test("the third request inside the window is refused and the next one waits", () => {
  const window = new SlidingWindow(10 * 60 * 1000);
  const start = Date.parse("2026-04-16T12:00:00.000Z");
  assert.equal(window.take("1.2.3.4", 2, start).allowed, true);
  assert.equal(window.take("1.2.3.4", 2, start + 1000).allowed, true);
  const blocked = window.take("1.2.3.4", 2, start + 2000);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.retryAfterSeconds, 598);
  assert.equal(window.take("5.6.7.8", 2, start + 2000).allowed, true);
  assert.equal(window.take("1.2.3.4", 2, start + 10 * 60 * 1000 + 1).allowed, true);
});

test("each conversation has its own allowance and one address is only a backstop", () => {
  const window = new SlidingWindow(10 * 60 * 1000);
  const start = Date.parse("2026-04-16T12:00:00.000Z");
  const allow = (conversationId: string, address: string, now: number) =>
    takeAiAllowance(window, { conversationId, address, limit: 1, now });
  assert.equal(allow("c1", "1.2.3.4", start).allowed, true);
  assert.equal(allow("c1", "1.2.3.4", start + 1).allowed, false);
  for (let i = 2; i <= AI_ADDRESS_CAP_MULTIPLIER; i += 1) {
    assert.equal(allow(`c${i}`, "1.2.3.4", start + i).allowed, true, `conversation ${i}`);
  }
  assert.equal(allow("overflow", "1.2.3.4", start + 100).allowed, false);
  assert.equal(allow("other", "5.6.7.8", start + 100).allowed, true);
});
