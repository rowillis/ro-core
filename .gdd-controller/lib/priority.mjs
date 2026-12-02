// Process designer: Rodney Willis
// now / next / later bands for ideas, plans, and goals. Lower rank sorts first.
import { fail } from "./core.mjs";

// governs: B-aa2dcc0b
export const PRIORITY_BANDS = { now: 1, next: 2, later: 3 };
// governs: B-aa2dcc0b
export const DEFAULT_BAND = "next";

// governs: B-aa2dcc0b
export function parseBand(value, flag = "--priority") {
  const band = String(value ?? "").trim().toLowerCase();
  if (!Object.hasOwn(PRIORITY_BANDS, band)) {
    fail("invalid_value", `${flag} must be now, next, or later`, { value });
  }
  return { band, rank: PRIORITY_BANDS[band] };
}

// governs: B-aa2dcc0b
export function readTimePriority(stored) {
  const band = stored?.band;
  if (band && Object.hasOwn(PRIORITY_BANDS, band)) {
    return {
      band,
      rank: PRIORITY_BANDS[band],
      source: stored.source || "goal-stored",
    };
  }
  return { band: DEFAULT_BAND, rank: PRIORITY_BANDS[DEFAULT_BAND], source: "read-time-default" };
}

// governs: B-aa2dcc0b
export function planEffectivePriority(parsed) {
  const effective = String(parsed.priority || "").toLowerCase();
  const copied = String(parsed.priorityCopied || "").toLowerCase();
  if (Object.hasOwn(PRIORITY_BANDS, effective)) {
    return {
      band: effective,
      rank: PRIORITY_BANDS[effective],
      source: copied && effective !== copied ? "plan-override" : "idea-copy",
    };
  }
  return readTimePriority(null);
}
