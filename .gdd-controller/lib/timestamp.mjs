// Process designer: Rodney Willis
// governs: B-5bd1287f
const TIMESTAMP = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-](\d{2}):(\d{2}))$/;

// governs: B-5bd1287f
export function readTimestamp(value) {
  if (typeof value !== "string") return null;
  const match = TIMESTAMP.exec(value);
  if (!match) return null;
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  const zoneOk = match[7] === undefined || (Number(match[7]) <= 23 && Number(match[8]) <= 59);
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth || hour > 23 || minute > 59 || second > 59 || !zoneOk) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Orders two RFC 3339 timestamps by the instants they name, not by their
 * text: two valid spellings of nearby moments can sort backwards as strings
 * when they carry different offsets ("2026-10-06T10:00:00-04:00" is 14:00Z,
 * after "2026-10-06T13:30:00Z") or one carries fractional seconds
 * (".500Z" sorts before "Z"). Negative when `a` is the earlier instant, 0
 * when both name the same one however they are spelled, positive when `a`
 * is later -- and null when either does not parse, because then the order is
 * unknown and a caller deciding something must say so rather than guess.
 */
// governs: B-ee9a918c
export function compareInstants(a, b) {
  const left = readTimestamp(a);
  const right = readTimestamp(b);
  if (left === null || right === null) return null;
  // Date supplies calendar/offset normalization; fractions remain decimal text
  // so even values finer than a Number can represent retain their order.
  const seconds = Math.sign(Math.floor(left / 1000) - Math.floor(right / 1000));
  if (seconds) return seconds;
  const leftFraction = /\.(\d+)/.exec(a)?.[1] ?? "";
  const rightFraction = /\.(\d+)/.exec(b)?.[1] ?? "";
  const width = Math.max(leftFraction.length, rightFraction.length);
  const l = leftFraction.padEnd(width, "0");
  const r = rightFraction.padEnd(width, "0");
  return l === r ? 0 : l < r ? -1 : 1;
}

/**
 * A total, deterministic sort order over timestamps, oldest first: by the
 * instant each names (see compareInstants), a value that does not parse
 * ordering as the oldest, and two values naming the same instant -- or two
 * that both fail to parse -- falling back to their text so the order never
 * depends on input order. Negate (swap the arguments) for newest first.
 */
// governs: B-0a21398b, B-26dbc5fd, B-ee9a918c
export function compareTimestamps(a, b) {
  const order = compareInstants(a, b);
  if (order !== null && order !== 0) return order;
  if (order === null) {
    const leftValid = readTimestamp(a) !== null;
    const rightValid = readTimestamp(b) !== null;
    if (leftValid !== rightValid) return leftValid ? 1 : -1;
  }
  return String(a).localeCompare(String(b));
}
