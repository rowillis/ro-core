// Process designer: Rodney Willis
// Per-browser preferences (section 4.2): Needs-you collapsed, per-thread
// collapsed, "Show finished work", the selected release, the last name typed
// into an approval card.
//
// localStorage is input this module does not control: it can throw outright
// (Safari private browsing, storage disabled), and a value can be absent,
// empty, or left over from an older version of this app in a shape that no
// longer parses. Every read recognises a closed set of forms and falls back to
// the caller's documented default on anything else, so a corrupt key degrades
// to the default rather than taking a screen down.
// governs: B-9bdd9705
const PREFIX = "gdd-app.";

/** Read one key as a string, or `fallback`. */
// governs: B-9bdd9705
export function readRaw(key, fallback = null, storage = globalStorage()) {
  if (!storage) return fallback;
  try {
    const value = storage.getItem(PREFIX + key);
    return typeof value === "string" ? value : fallback;
  } catch {
    // Disabled, quota-exceeded, or a cross-origin frame. Not an error here.
    return fallback;
  }
}

/** Write one key. A storage that refuses the write is not an error either. */
// governs: B-9bdd9705
export function writeRaw(key, value, storage = globalStorage()) {
  if (!storage) return false;
  try {
    storage.setItem(PREFIX + key, String(value));
    return true;
  } catch {
    return false;
  }
}

// governs: B-9bdd9705
export function removeRaw(key, storage = globalStorage()) {
  if (!storage) return false;
  try {
    storage.removeItem(PREFIX + key);
    return true;
  } catch {
    return false;
  }
}

/**
 * A remembered boolean. The only two forms recognised are "1" and "0"; every
 * other stored string, including one written by an earlier version of this
 * app, falls back to `fallback`.
 */
// governs: B-9bdd9705
export function readFlag(key, fallback = false, storage = globalStorage()) {
  const raw = readRaw(key, null, storage);
  if (raw === "1") return true;
  if (raw === "0") return false;
  return fallback;
}

// governs: B-9bdd9705
export function writeFlag(key, value, storage = globalStorage()) {
  return writeRaw(key, value ? "1" : "0", storage);
}

/**
 * A remembered set of ids, stored as a JSON array of strings. Anything that is
 * not a JSON array of strings — a bare string, an object, truncated JSON —
 * reads as the empty set.
 */
// governs: B-9bdd9705
export function readSet(key, storage = globalStorage()) {
  const raw = readRaw(key, null, storage);
  if (!raw) return new Set();
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return new Set();
  }
  if (!Array.isArray(parsed)) return new Set();
  return new Set(parsed.filter((item) => typeof item === "string"));
}

// governs: B-9bdd9705
export function writeSet(key, value, storage = globalStorage()) {
  return writeRaw(key, JSON.stringify([...value].filter((item) => typeof item === "string")), storage);
}

/**
 * A remembered single-line name, for the approval card's name field.
 *
 * Trimmed, length-capped, and refused outright if it carries a control
 * character — the name reaches the controller as `--approved-by`, and a
 * remembered value is one the app would be filling in on a person's behalf, so
 * it is held to the same closed form the plan states for a typed one. The app
 * prefills the field with it; it never sends it without the person acting.
 */
// governs: B-f6516d05, B-9bdd9705
export function readApprover(storage = globalStorage()) {
  const raw = readRaw("approver", null, storage);
  if (typeof raw !== "string") return "";
  const name = raw.trim();
  if (!name || name.length > 120) return "";
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(name)) return "";
  return name;
}

// governs: B-f6516d05, B-9bdd9705
export function writeApprover(name, storage = globalStorage()) {
  if (typeof name !== "string") return false;
  const trimmed = name.trim();
  // Clearing the field is a person saying "do not remember me", which is an
  // instruction, not a malformed value: forget the old name rather than
  // leaving a stale one to be prefilled on the next card.
  if (!trimmed) return removeRaw("approver", storage);
  // eslint-disable-next-line no-control-regex
  if (trimmed.length > 120 || /[\u0000-\u001f\u007f]/.test(trimmed)) return false;
  return writeRaw("approver", trimmed, storage);
}

/** The keys this app stores, so a test can hold the prefix and the list. */
// governs: B-9bdd9705
export const KEYS = {
  needsCollapsed: "needs-collapsed",
  showFinished: "show-finished",
  release: "release",
  threadsCollapsed: "threads-collapsed",
  approver: "approver",
  costPeriod: "cost-period",
  defectFilter: "defect-filter",
  outcomesArea: "outcomes-area",
};

// governs: none
export const STORAGE_PREFIX = PREFIX;

// governs: B-9bdd9705
function globalStorage() {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/**
 * One remembered choice from a closed set.
 *
 * The set is the caller's, and anything outside it reads as the fallback: a
 * value an older version of this app wrote, a value a person typed into
 * devtools, or nothing at all. The screen never has to render a filter it does
 * not have.
 */
// governs: B-9bdd9705
export function readChoice(key, allowed, fallback, storage = globalStorage()) {
  const raw = readRaw(key, null, storage);
  const set = Array.isArray(allowed) ? allowed : [];
  return set.includes(raw) ? raw : fallback;
}
