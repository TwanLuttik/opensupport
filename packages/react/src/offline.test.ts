import assert from "node:assert/strict";
import test from "node:test";
import { visitorEmailForStart } from "./offline.js";

test("offline start uses the typed email, or the visitor email when the field is empty", () => {
  const cases = [
    [true, "", "ada@example.com", "ada@example.com"],
    [true, "   ", "ada@example.com", "ada@example.com"],
    [true, " other@example.com ", "ada@example.com", "other@example.com"],
    [false, "", "ada@example.com", "ada@example.com"],
    [true, "", undefined, undefined],
  ] as const;
  for (const [away, offlineEmail, visitorEmail, expected] of cases) {
    const actual = visitorEmailForStart(away, offlineEmail, visitorEmail);
    assert.equal(actual, expected);
  }
});
