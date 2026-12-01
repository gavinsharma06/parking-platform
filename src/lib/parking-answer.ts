import { evaluateSpot, formatDuration, formatTime, localClock, timeToMinutes } from "./parking-rules";
import type { LocalClock, ParkingRule } from "./parking-rules";

// ─── Plain-language "Can I park here?" answer ─────────────────────────────────

export type ParkingAnswer = {
  answer: string;
  can_park: boolean | null;
};

/**
 * Answer for a pole where every active prohibition points one way, so the
 * other side of the sign can still be used.
 */
function oneSideBlockedAnswer(
  side: "left" | "right",
  blocking: ParkingRule[],
  nextRestrictionAt: string | null,
): ParkingAnswer {
  const blocked = side === "left" ? "← left" : "→ right";
  const open = side === "left" ? "right" : "left";

  // Say how long it lasts only when that is certain: no rule has hours at
  // all, or a single rule gives the end time.
  let duration = "";
  if (blocking.every((r) => !r.time_window)) duration = " at all times";
  else if (blocking.length === 1 && blocking[0].time_window) {
    duration = ` until ${formatTime(blocking[0].time_window.end)}`;
  }

  const upcoming = nextRestrictionAt ? ` Restrictions begin at ${formatTime(nextRestrictionAt)}.` : "";
  return {
    answer: `No parking ${blocked}${duration}. The ${open} side is free to park right now.${upcoming}`,
    can_park: true,
  };
}

/**
 * Start time ("HH:MM") of the next restriction that begins later today, or null.
 * permit_only counts as a restriction so the answer can warn "free now, permit
 * zone starts at 8AM" even though permit_only is not is_prohibited.
 */
export function nextRestrictionStart(rules: ParkingRule[], clock: LocalClock): string | null {
  let next: string | null = null;

  for (const rule of rules) {
    const isRestriction = rule.is_prohibited || rule.rule_type === "permit_only";
    if (!isRestriction || !rule.time_window) continue;
    if (rule.days !== null && !rule.days.includes(clock.day)) continue;

    const start = timeToMinutes(rule.time_window.start);
    if (start > clock.minutes && (next === null || start < timeToMinutes(next))) {
      next = rule.time_window.start;
    }
  }

  return next;
}

/**
 * Turns a sign's rules into a yes/no answer for the instant `now`.
 * `now` is evaluated in the parking timezone, not the host's.
 */
export function generateAnswer(rules: ParkingRule[], now: Date = new Date()): ParkingAnswer {
  const status = evaluateSpot(rules, now);
  const nextRestrictionAt = nextRestrictionStart(rules, localClock(now));

  switch (status.status) {
    case "no_stopping":
      return { answer: "No. Tow-away zone in effect. Do not stop here.", can_park: false };

    case "no_parking": {
      // If ALL active prohibited rules are directional (left/right only, not both/null),
      // the other side may be free - give a directional answer instead of a blanket "no".
      const activeProhibited = status.activeRules.filter((r) => r.is_prohibited);
      const allDirectional =
        activeProhibited.length > 0 &&
        activeProhibited.every((r) => r.direction === "left" || r.direction === "right");

      if (allDirectional) {
        const leftBlocked  = activeProhibited.some((r) => r.direction === "left");
        const rightBlocked = activeProhibited.some((r) => r.direction === "right");
        if (leftBlocked && !rightBlocked) return oneSideBlockedAnswer("left", activeProhibited, nextRestrictionAt);
        if (rightBlocked && !leftBlocked) return oneSideBlockedAnswer("right", activeProhibited, nextRestrictionAt);
      }

      const active = status.activeRules.find((r) => r.is_prohibited && r.time_window);
      if (active?.time_window) {
        return {
          answer: `No. No parking right now. Restriction lifts at ${formatTime(active.time_window.end)}.`,
          can_park: false,
        };
      }
      return { answer: "No. No parking allowed here.", can_park: false };
    }

    case "paid": {
      const paid = status.activeRules.find((r) => r.rule_type === "paid");
      const limit = paid?.time_limit_minutes;
      const end = paid?.time_window?.end;
      let answer = "Yes. Paid parking.";
      if (limit) answer = `Yes. Paid parking, ${formatDuration(limit)} maximum.`;
      if (end) answer += ` Meters enforced until ${formatTime(end)}.`;
      return { answer, can_park: true };
    }

    case "permit":
      return { answer: "No. Permit zone. A residential parking permit is required.", can_park: false };

    case "accessible":
      return { answer: "No. Accessible parking only. A valid accessibility permit is required.", can_park: false };

    case "free": {
      // Only a limit that applies right now. Outside its hours there is none.
      const limitRule = status.activeRules.find((r) => r.time_limit_minutes && !r.is_prohibited);
      const timeLimit = limitRule?.time_limit_minutes;
      let answer = "Yes. Free to park here.";
      if (timeLimit) answer = `Yes. Free parking, ${formatDuration(timeLimit)} maximum.`;
      if (nextRestrictionAt) answer += ` Restrictions begin at ${formatTime(nextRestrictionAt)}.`;
      return { answer, can_park: true };
    }

    default:
      return {
        answer: "Unable to read this sign clearly. Please check the posted sign directly.",
        can_park: null,
      };
  }
}
