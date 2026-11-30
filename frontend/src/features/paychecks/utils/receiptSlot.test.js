import { describe, expect, it } from "vitest";
import { pickReceiptSlot } from "./receiptSlot";

const current = { anchor: "2026-09-10", relation: "current", earliestExpectedDate: "2026-09-07", latestExpectedDate: "2026-09-12" };
const previous = { anchor: "2026-08-10", relation: "previous", earliestExpectedDate: "2026-08-07", latestExpectedDate: "2026-08-12" };
const slots = [current, previous];

describe("pickReceiptSlot", () => {
  it("returns null without slots", () => {
    expect(pickReceiptSlot([], "2026-09-10")).toBeNull();
    expect(pickReceiptSlot(undefined, "2026-09-10")).toBeNull();
  });
  it("prefers the slot whose range contains the date", () => {
    expect(pickReceiptSlot(slots, "2026-09-08")).toBe(current);
    expect(pickReceiptSlot(slots, "2026-08-11")).toBe(previous);
  });
  it("falls back to the nearest anchor for out-of-window dates", () => {
    expect(pickReceiptSlot(slots, "2026-08-20")).toBe(previous);
    expect(pickReceiptSlot(slots, "2026-09-01")).toBe(current);
    expect(pickReceiptSlot(slots, "2026-10-30")).toBe(current);
  });
  it("breaks an exact tie toward the earlier anchor", () => {
    const a = { anchor: "2026-09-04", relation: "previous", earliestExpectedDate: "2026-09-01", latestExpectedDate: "2026-09-06" };
    const b = { anchor: "2026-09-18", relation: "current", earliestExpectedDate: "2026-09-15", latestExpectedDate: "2026-09-20" };
    expect(pickReceiptSlot([b, a], "2026-09-11")).toBe(a);
  });
  it("keeps the first slot when the date is unusable", () => {
    expect(pickReceiptSlot(slots, "")).toBe(current);
  });
});
