// ─── Rule types ───────────────────────────────────────────────────────────────

export type RuleType =
  | "paid"
  | "free"
  | "permit_only"
  | "accessible"
  | "no_parking"
  | "no_stopping"
  | "street_cleaning"
  | "tow_away";

export type TimeWindow = {
  start: string; // "HH:MM" 24h
  end: string;   // "HH:MM" 24h
};

export type ParkingRule = {
  rule_type: RuleType;
  is_prohibited: boolean;
  days: number[] | null;          // null = all days; 0=Sun 1=Mon … 6=Sat
  time_window: TimeWindow | null; // null = 24/7
  time_limit_minutes: number | null;
  cost_per_hour: number | null;
  permit_zone: string | null;
  tow_away: boolean;
  direction: "left" | "right" | "both" | null; // arrow direction on the sign
  raw_text: string;
};

export type SpotSchedule = {
  rules: ParkingRule[];
};

export type ExtractedParkingData = {
  rules: ParkingRule[];
  raw_text: string;
  confidence: number;
  // Derived summary kept for backward compat with existing DB columns
  parking_type: "free" | "paid" | "permit" | "accessible" | "unknown";
  time_limit_minutes: number | null;
  cost_per_hour: number | null;
  schedule: string | null;
};

// ─── Status ───────────────────────────────────────────────────────────────────

export type SpotStatus = {
  status: "free" | "paid" | "permit" | "accessible" | "no_parking" | "no_stopping" | "unknown";
  activeRules: ParkingRule[];
  label: string;
  color: string;
};

export const STATUS_COLOR: Record<string, string> = {
  free:        "#15803d",
  paid:        "#ea580c",
  permit:      "#d97706",
  accessible:  "#0284c7",
  no_parking:  "#dc2626",
  no_stopping: "#dc2626",
  unknown:     "#6b7280",
};

export const STATUS_LABEL: Record<string, string> = {
  free:        "Free parking",
  paid:        "Paid parking",
  permit:      "Permit only",
  accessible:  "Accessible only",
  no_parking:  "No parking",
  no_stopping: "No stopping / Tow away",
  unknown:     "Unknown",
};

// ─── Time helpers ─────────────────────────────────────────────────────────────

export function timeToMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + (m ?? 0);
}

// ─── Local clock ──────────────────────────────────────────────────────────────
// Sign rules are written in the local time of the street they stand on, so
// they must be evaluated in that timezone - never in the timezone of whatever
// machine runs the code (servers usually run in UTC, visitors may be anywhere).

const DEFAULT_PARKING_TIME_ZONE = "America/Halifax";

/** IANA timezone the parking rules apply in. Override with NEXT_PUBLIC_PARKING_TIME_ZONE. */
export const PARKING_TIME_ZONE =
  process.env.NEXT_PUBLIC_PARKING_TIME_ZONE?.trim() || DEFAULT_PARKING_TIME_ZONE;

export type LocalClock = {
  day: number;     // 0=Sun … 6=Sat
  minutes: number; // minutes since local midnight
};

const WEEKDAY_INDEX: Record<string, number> = {
  Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6,
};

const clockFormatters = new Map<string, Intl.DateTimeFormat>();

function getClockFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = clockFormatters.get(timeZone);
  if (!formatter) {
    const options: Intl.DateTimeFormatOptions = {
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    };
    try {
      formatter = new Intl.DateTimeFormat("en-US", { ...options, timeZone });
    } catch {
      // Unknown timezone name in the env var: fall back rather than crash.
      formatter = new Intl.DateTimeFormat("en-US", { ...options, timeZone: DEFAULT_PARKING_TIME_ZONE });
    }
    clockFormatters.set(timeZone, formatter);
  }
  return formatter;
}

/** Weekday and time of day for `date` as seen on a clock in `timeZone`. */
export function localClock(date: Date = new Date(), timeZone: string = PARKING_TIME_ZONE): LocalClock {
  let weekday = "";
  let hour = 0;
  let minute = 0;

  for (const part of getClockFormatter(timeZone).formatToParts(date)) {
    if (part.type === "weekday") weekday = part.value;
    else if (part.type === "hour") hour = Number(part.value);
    else if (part.type === "minute") minute = Number(part.value);
  }

  return { day: WEEKDAY_INDEX[weekday], minutes: hour * 60 + minute };
}

/** Whether `rule` applies at the given local day and time. */
export function isRuleActiveAt(rule: ParkingRule, clock: LocalClock): boolean {
  const minutesNow = clock.minutes;
  const appliesOn = (day: number) => rule.days === null || rule.days.includes(day);

  if (!rule.time_window) return appliesOn(clock.day);

  const start = timeToMinutes(rule.time_window.start);
  const end = timeToMinutes(rule.time_window.end);

  if (start <= end) {
    return appliesOn(clock.day) && minutesNow >= start && minutesNow < end;
  }

  // Overnight window e.g. Fri 23:00–06:00. `days` names the day the window
  // starts on, so the part after midnight belongs to the previous day.
  if (minutesNow >= start) return appliesOn(clock.day);
  if (minutesNow < end) return appliesOn((clock.day + 6) % 7);
  return false;
}

/** Whether `rule` applies at the instant `now`, in the parking timezone. */
export function isRuleActive(rule: ParkingRule, now: Date = new Date()): boolean {
  return isRuleActiveAt(rule, localClock(now));
}

/**
 * Given a set of rules and the current time, returns the effective parking status.
 * `now` is an instant; it is evaluated in the parking timezone, not the host's.
 * Priority: no_stopping > no_parking/street_cleaning > paid > permit > accessible > free.
 * If rules exist but none are active right now, parking is implicitly free.
 */
export function evaluateSpot(rules: ParkingRule[], now: Date = new Date()): SpotStatus {
  const clock = localClock(now);
  const activeRules = rules.filter((r) => isRuleActiveAt(r, clock));

  const prohibited = activeRules.filter((r) => r.is_prohibited);

  if (prohibited.some((r) => r.rule_type === "no_stopping" || r.tow_away)) {
    return { status: "no_stopping", activeRules, label: STATUS_LABEL.no_stopping, color: STATUS_COLOR.no_stopping };
  }
  // Accessible-only spots: Gemini extracts a no_parking rule (general public)
  // alongside an accessible rule (permit holders). Treat the spot as accessible
  // rather than a plain no_parking so the answer and map colour are correct.
  if (prohibited.length > 0) {
    const hasAccessible = activeRules.some((r) => r.rule_type === "accessible" && !r.is_prohibited);
    const onlyNoParking = prohibited.every((r) => r.rule_type === "no_parking" || r.rule_type === "street_cleaning");
    if (hasAccessible && onlyNoParking) {
      return { status: "accessible", activeRules, label: STATUS_LABEL.accessible, color: STATUS_COLOR.accessible };
    }
    return { status: "no_parking", activeRules, label: STATUS_LABEL.no_parking, color: STATUS_COLOR.no_parking };
  }

  const allowed = activeRules.filter((r) => !r.is_prohibited);
  const paid      = allowed.find((r) => r.rule_type === "paid");
  if (paid)       return { status: "paid",       activeRules, label: STATUS_LABEL.paid,       color: STATUS_COLOR.paid };
  const permit    = allowed.find((r) => r.rule_type === "permit_only");
  if (permit)     return { status: "permit",     activeRules, label: STATUS_LABEL.permit,     color: STATUS_COLOR.permit };
  const accessible = allowed.find((r) => r.rule_type === "accessible");
  if (accessible) return { status: "accessible", activeRules, label: STATUS_LABEL.accessible, color: STATUS_COLOR.accessible };
  const free       = allowed.find((r) => r.rule_type === "free");
  if (free)        return { status: "free",      activeRules, label: STATUS_LABEL.free,       color: STATUS_COLOR.free };

  // Rules exist but none active now → implicitly free outside restricted hours
  if (rules.length > 0) {
    return { status: "free", activeRules: [], label: "Free (outside restricted hours)", color: STATUS_COLOR.free };
  }

  return { status: "unknown", activeRules: [], label: STATUS_LABEL.unknown, color: STATUS_COLOR.unknown };
}

// ─── Display helpers ──────────────────────────────────────────────────────────

export function formatTime(hhmm: string): string {
  const [h, m] = hhmm.split(":").map(Number);
  const period = h < 12 ? "AM" : "PM";
  const hour = h === 0 ? 12 : h > 12 ? h - 12 : h;
  return m === 0 ? `${hour}${period}` : `${hour}:${String(m).padStart(2, "0")}${period}`;
}

/** 90 → "1h 30m", 120 → "2h", 45 → "45m". */
export function formatDuration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return [h > 0 ? `${h}h` : "", m > 0 ? `${m}m` : ""].filter(Boolean).join(" ");
}

export function formatTimeWindow(tw: TimeWindow): string {
  return `${formatTime(tw.start)}–${formatTime(tw.end)}`;
}

const DAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function formatDays(days: number[] | null): string {
  if (!days || days.length === 7) return "Every day";
  if (days.length === 5 && [1, 2, 3, 4, 5].every((d) => days.includes(d))) return "Mon–Fri";
  if (days.length === 6 && [1, 2, 3, 4, 5, 6].every((d) => days.includes(d))) return "Mon–Sat";
  if (days.length === 2 && days.includes(0) && days.includes(6)) return "Sat–Sun";
  if (days.length === 1) return DAY_SHORT[days[0]];
  return days.map((d) => DAY_SHORT[d]).join(", ");
}

/** The detail line under a rule: direction, hours, days, limit, cost and zone. */
export function ruleDetails(rule: ParkingRule): string {
  return [
    rule.direction === "left"  ? "← Left"  : null,
    rule.direction === "right" ? "→ Right" : null,
    rule.time_window ? formatTimeWindow(rule.time_window) : "24/7",
    formatDays(rule.days),
    rule.time_limit_minutes ? `${formatDuration(rule.time_limit_minutes)} max` : null,
    rule.cost_per_hour != null ? `$${rule.cost_per_hour.toFixed(2)}/hr` : null,
    rule.permit_zone ? `Zone ${rule.permit_zone}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function ruleLabel(rule: ParkingRule): string {
  const parts: string[] = [];

  switch (rule.rule_type) {
    case "no_stopping":     parts.push("No stopping"); break;
    case "no_parking":      parts.push("No parking");  break;
    case "street_cleaning": parts.push("Street cleaning"); break;
    case "tow_away":        parts.push("Tow away"); break;
    case "paid":            parts.push("Paid parking"); break;
    case "permit_only":     parts.push("Permit only"); break;
    case "accessible":      parts.push("Accessible only"); break;
    case "free":            parts.push("Free parking"); break;
  }

  if (rule.tow_away && rule.rule_type !== "tow_away" && rule.rule_type !== "no_stopping") {
    parts.push("(tow-away)");
  }
  if (rule.direction === "left")  parts.push("← Left");
  if (rule.direction === "right") parts.push("→ Right");
  if (rule.time_window)         parts.push(formatTimeWindow(rule.time_window));
  if (rule.days)                parts.push(formatDays(rule.days));
  if (rule.time_limit_minutes) parts.push(`${formatDuration(rule.time_limit_minutes)} max`);
  if (rule.cost_per_hour)       parts.push(`$${rule.cost_per_hour.toFixed(2)}/hr`);
  if (rule.permit_zone)         parts.push(`Zone ${rule.permit_zone}`);

  return parts.join(" · ");
}

export const RULE_TYPE_COLOR: Record<RuleType, string> = {
  paid:           "#ea580c",
  free:           "#15803d",
  permit_only:    "#d97706",
  accessible:     "#0284c7",
  no_parking:     "#dc2626",
  no_stopping:    "#dc2626",
  street_cleaning:"#0891b2",
  tow_away:       "#dc2626",
};

export const RULE_TYPE_LABEL: Record<RuleType, string> = {
  paid:           "Paid",
  free:           "Free",
  permit_only:    "Permit only",
  accessible:     "Accessible",
  no_parking:     "No parking",
  no_stopping:    "No stopping",
  street_cleaning:"Street cleaning",
  tow_away:       "Tow away",
};

// ─── HRM on-street paid parking default ──────────────────────────────────────
// Halifax on-street metered parking is enforced Mon–Fri 8AM–6PM only.
// Free after 6PM on weekdays, all day weekends, and most holidays.
// Source: HRM parking bylaws + Downtown Halifax Business Commission.
// Applied as a fallback for paid spots that have no explicit schedule in the DB.
export const HALIFAX_DEFAULT_PAID_RULES: ParkingRule[] = [
  {
    rule_type:          "paid",
    is_prohibited:      false,
    days:               [1, 2, 3, 4, 5], // Mon–Fri
    time_window:        { start: "08:00", end: "18:00" },
    time_limit_minutes: null,
    cost_per_hour:      null,
    permit_zone:        null,
    tow_away:           false,
    direction:          "both",
    raw_text:           "Payment required 8AM–6PM Mon–Fri (HRM on-street default)",
  },
];

// ─── Derive legacy parking_type from rules ────────────────────────────────────

export function deriveParkingType(rules: ParkingRule[]): "free" | "paid" | "permit" | "accessible" | "unknown" {
  const types = rules.map((r) => r.rule_type);
  if (types.includes("accessible"))   return "accessible";
  if (types.includes("permit_only"))  return "permit";
  if (types.includes("paid"))         return "paid";
  if (types.length > 0)               return "free"; // restricted at times but free otherwise
  return "unknown";
}

// ─── Validate extracted data from an untrusted source ─────────────────────────
// Used for model output and for extractions a browser attached to a submission.

const CLOCK_TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isTimeLimit(value: unknown): value is number | null {
  return value === null || (typeof value === "number" && Number.isSafeInteger(value) && value > 0);
}

function isCost(value: unknown): value is number | null {
  return value === null || (typeof value === "number" && Number.isFinite(value) && value >= 0);
}

function isParkingRule(value: unknown): value is ParkingRule {
  if (!isObject(value)) return false;

  const { rule_type, is_prohibited, days, time_window, tow_away, direction } = value;
  const validDays = days === null || (Array.isArray(days) && days.length > 0 &&
    days.every((day) => Number.isInteger(day) && day >= 0 && day <= 6));
  const validWindow = time_window === null || (isObject(time_window) &&
    typeof time_window.start === "string" && CLOCK_TIME.test(time_window.start) &&
    typeof time_window.end === "string" && (CLOCK_TIME.test(time_window.end) || time_window.end === "24:00"));

  return typeof rule_type === "string" && Object.hasOwn(RULE_TYPE_LABEL, rule_type) &&
    typeof is_prohibited === "boolean" && typeof tow_away === "boolean" && validDays && validWindow &&
    (direction === null || direction === "left" || direction === "right" || direction === "both") &&
    isTimeLimit(value.time_limit_minutes) && isCost(value.cost_per_hour) &&
    (value.permit_zone === null || typeof value.permit_zone === "string") && typeof value.raw_text === "string";
}

/**
 * Returns `value` as parking data if it has the expected shape, otherwise null.
 * `parking_type` is always re-derived from the rules rather than trusted.
 */
export function parseExtractedParkingData(value: unknown): ExtractedParkingData | null {
  if (!isObject(value)) return null;

  const { rules, raw_text, confidence, time_limit_minutes, cost_per_hour, schedule } = value;
  if (!Array.isArray(rules) || !rules.every(isParkingRule) || typeof raw_text !== "string" ||
    typeof confidence !== "number" || !(confidence >= 0 && confidence <= 1) ||
    !isTimeLimit(time_limit_minutes) || !isCost(cost_per_hour) ||
    (schedule !== null && typeof schedule !== "string")) {
    return null;
  }

  return { rules, raw_text, confidence, parking_type: deriveParkingType(rules), time_limit_minutes, cost_per_hour, schedule };
}

// ─── Haversine distance (metres) ──────────────────────────────────────────────
// Unused since nearby-spot matching moved into the review_sign_submission
// database function (PostGIS ST_DWithin). Kept commented out for reference.

// export function haversineMetres(lat1: number, lng1: number, lat2: number, lng2: number): number {
//   const R = 6_371_000;
//   const dLat = ((lat2 - lat1) * Math.PI) / 180;
//   const dLng = ((lng2 - lng1) * Math.PI) / 180;
//   const a =
//     Math.sin(dLat / 2) ** 2 +
//     Math.cos((lat1 * Math.PI) / 180) *
//       Math.cos((lat2 * Math.PI) / 180) *
//       Math.sin(dLng / 2) ** 2;
//   return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
// }
