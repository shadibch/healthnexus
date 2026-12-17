import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_REMINDER_INTERVAL_MINUTES,
  reminderIntervalMinutes,
  reminderWindowMinutes,
} from "../src/lib/reminder-timing.ts";

test("interval defaults to 15 minutes when unset or invalid", () => {
  assert.equal(DEFAULT_REMINDER_INTERVAL_MINUTES, 15);
  assert.equal(reminderIntervalMinutes(undefined), 15);
  assert.equal(reminderIntervalMinutes(""), 15);
  assert.equal(reminderIntervalMinutes("abc"), 15);
});

test("interval reads the env value and is clamped to 1–60", () => {
  assert.equal(reminderIntervalMinutes("5"), 5);
  assert.equal(reminderIntervalMinutes(" 30 "), 30);
  assert.equal(reminderIntervalMinutes("0"), 1);
  assert.equal(reminderIntervalMinutes("-4"), 1);
  assert.equal(reminderIntervalMinutes("240"), 60);
});

test("look-back window always covers the gap between runs", () => {
  for (const interval of [1, 5, 15, 30, 60]) {
    const window = reminderWindowMinutes(interval);
    assert.ok(window >= interval * 2, `window ${window} too small for interval ${interval}`);
    assert.ok(window >= 10, "window never shrinks below the original 10 minutes");
  }
  assert.equal(reminderWindowMinutes(5), 10);
  assert.equal(reminderWindowMinutes(15), 30);
});
