import { describe, expect, it } from "vitest";

import { generateAnswer } from "../parking-answer";
import { formatDuration, ruleDetails } from "../parking-rules";
import type { ParkingRule } from "../parking-rules";

// Halifax is UTC-3 in July, so these are a Wednesday at 5PM and 7PM local time.
const WED_5PM = new Date("2026-07-15T20:00:00Z");
const WED_7PM = new Date("2026-07-15T22:00:00Z");

function rule(overrides: Partial<ParkingRule>): ParkingRule {
  return {
    rule_type: "free",
    is_prohibited: false,
    days: null,
    time_window: null,
    time_limit_minutes: null,
    cost_per_hour: null,
    permit_zone: null,
    tow_away: false,
    direction: null,
    raw_text: "",
    ...overrides,
  };
}

const noParking = (overrides: Partial<ParkingRule>) =>
  rule({ rule_type: "no_parking", is_prohibited: true, ...overrides });

describe("a sign that blocks only one side", () => {
  it("says at all times only when the rule has no hours", () => {
    const { answer, can_park } = generateAnswer([noParking({ direction: "left" })], WED_5PM);

    expect(can_park).toBe(true);
    expect(answer).toBe("No parking ← left at all times. The right side is free to park right now.");
  });

  it("gives the end time of a timed rule instead of calling it permanent", () => {
    const timed = noParking({ direction: "right", time_window: { start: "08:00", end: "18:00" } });

    expect(generateAnswer([timed], WED_5PM).answer)
      .toBe("No parking → right until 6PM. The left side is free to park right now.");
  });

  it("gives no duration when several rules with different hours apply", () => {
    const rules = [
      noParking({ direction: "left", time_window: { start: "08:00", end: "18:00" } }),
      noParking({ direction: "left", time_window: { start: "16:00", end: "20:00" } }),
    ];

    expect(generateAnswer(rules, WED_5PM).answer)
      .toBe("No parking ← left. The right side is free to park right now.");
  });

  it("describes a later restriction without assuming it is street cleaning", () => {
    const rules = [
      noParking({ direction: "left" }),
      rule({ rule_type: "no_stopping", is_prohibited: true, direction: "both", time_window: { start: "22:00", end: "23:00" } }),
    ];

    const { answer } = generateAnswer(rules, WED_5PM);

    expect(answer).toContain("Restrictions begin at 10PM.");
    expect(answer).not.toContain("Street cleaning");
    expect(answer).not.toContain("always");
  });
});

describe("time limits in the answer", () => {
  const twoHourZone = rule({
    rule_type: "free",
    days: [1, 2, 3, 4, 5],
    time_window: { start: "08:00", end: "18:00" },
    time_limit_minutes: 120,
  });

  it("mentions the limit while the rule applies", () => {
    expect(generateAnswer([twoHourZone], WED_5PM).answer).toBe("Yes. Free parking, 2h maximum.");
  });

  it("does not mention a limit outside the rule's hours", () => {
    expect(generateAnswer([twoHourZone], WED_7PM).answer).toBe("Yes. Free to park here.");
  });
});

describe("formatDuration", () => {
  it.each([
    [45, "45m"],
    [120, "2h"],
    [90, "1h 30m"],
  ])("formats %i minutes as %s", (minutes, expected) => {
    expect(formatDuration(minutes)).toBe(expected);
  });
});

describe("ruleDetails", () => {
  it("lists hours, days, limit and cost in one line", () => {
    const meter = rule({
      rule_type: "paid",
      days: [1, 2, 3, 4, 5],
      time_window: { start: "08:00", end: "18:00" },
      time_limit_minutes: 120,
      cost_per_hour: 2.5,
    });

    expect(ruleDetails(meter)).toBe("8AM–6PM · Mon–Fri · 2h max · $2.50/hr");
  });

  it("shows the arrow, 24/7 and the permit zone", () => {
    const permit = rule({ rule_type: "permit_only", direction: "left", permit_zone: "A" });

    expect(ruleDetails(permit)).toBe("← Left · 24/7 · Every day · Zone A");
  });
});
