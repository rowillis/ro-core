// Process designer: Rodney Willis
// Section 2 of the ratified prototype: the status vocabulary, implemented once
// and shared. Every screen that draws a dot, a chip, a label or a rolled-up
// line colour reads it from here, so "satisfied is orange and says 'needs your
// OK'" is answered in one place rather than per screen.
//
// The display states are AUTHORED, like the tones in lib/tones.mjs and for the
// same reason: no import produces "a satisfied goal is waiting on a person, so
// draw it orange and say so". What is NOT authored is the vocabulary a status
// comes from — `TONES` keys are built from the controller's own transition
// tables at runtime, so this module can tell a status the controller gained
// from a status that does not exist, and says which on the screen rather than
// drawing it as nothing in particular.
import { TONES } from "./tones.js";
import { escapeHtml } from "./render.js";

/**
 * The SpecialSymbolIcon codes the prototype uses. Shipped with the word, never
 * instead of it: the glyph is a second carrier, not the only one.
 */
// governs: B-b61a072b
export const GLYPHS = {
  running: ">",
  needs_ok: "!",
  done: "/",
  defect: "x",
  not_started: "O",
  decision: "@",
};

/**
 * The six display states of section 2, plus the two the prototype is silent on
 * and the controller can still write (see `BEYOND_SECTION_2`).
 *
 * `fill` is the dot: "filled", "hollow", or "dashed" for a hollow dot with a
 * dashed ring. `halo` is the running state's outer glow, which nothing else
 * carries. A line in the branch map takes `color` from the dot it ends in.
 */
// governs: B-b61a072b
export const DISPLAY_STATES = {
  running: { key: "running", label: "Running", color: "var(--color-status-info)", fill: "filled", halo: true, glyph: GLYPHS.running },
  satisfied: { key: "satisfied", label: "Satisfied, needs your OK", color: "var(--color-warning)", fill: "filled", halo: false, glyph: GLYPHS.needs_ok },
  accepted: { key: "accepted", label: "Accepted", color: "var(--color-status-success)", fill: "filled", halo: false, glyph: GLYPHS.done },
  queued: { key: "queued", label: "Queued", color: "var(--color-neutral-400)", fill: "hollow", halo: false, glyph: GLYPHS.not_started },
  unplanned: { key: "unplanned", label: "Not a goal yet", color: "var(--color-neutral-500)", fill: "dashed", halo: false, glyph: GLYPHS.not_started },
  defect: { key: "defect", label: "Open defect", color: "var(--color-caution)", fill: "filled", halo: false, glyph: GLYPHS.defect },
  // Beyond section 2, and not optional. The controller writes `blocked`,
  // `paused`, `awaiting_human` and `parked` today, and a goal in one of them
  // has to draw as SOMETHING — the prototype's six cover the happy path of a
  // thread and say nothing about a goal that stopped. Left out, these fell to
  // the unknown branch below and drew as an unrecognised status, which is a
  // lie: the app recognises `blocked` perfectly well.
  held: { key: "held", label: "Waiting on a person", color: "var(--color-human)", fill: "filled", halo: false, glyph: GLYPHS.decision },
  struck: { key: "struck", label: "Closed without finishing", color: "var(--color-neutral-500)", fill: "hollow", halo: false, glyph: GLYPHS.not_started },
};

/** The two states above that section 2 does not define, named so a test can hold the line. */
// governs: B-b61a072b
export const BEYOND_SECTION_2 = ["held", "struck"];

/**
 * Controller status -> display state. A closed set, deliberately: the
 * controller's vocabulary is input this module does not control, and a status
 * it gains tomorrow must not be guessed at.
 */
// governs: B-b61a072b
const STATUS_DISPLAY = {
  active: "running",
  satisfied: "satisfied",
  accepted: "accepted",
  deployed: "accepted",
  done: "accepted",
  verified: "accepted",
  resolved: "accepted",
  ready: "queued",
  planned: "queued",
  proposed: "queued",
  draft: "queued",
  open: "queued",
  pending: "queued",
  carried: "queued",
  // A plan slice that has not been emitted. The controller reports every
  // pending slice as `unemitted`, so the "Not a goal yet" lane shows one state.
  unemitted: "unplanned",
  failed: "defect",
  invalidated: "defect",
  blocked: "held",
  paused: "held",
  awaiting_human: "held",
  parked: "held",
  cancelled: "struck",
  migrated: "struck",
  superseded: "struck",
  waived: "struck",
  rejected: "struck",
  discarded: "struck",
  ignored: "struck",
};

/**
 * The display state for a status the app does not recognise.
 *
 * Reached two ways, and it matters which: a status the CONTROLLER can write
 * that this table does not map (the app is behind), or a string from nowhere at
 * all. Both draw as grey with the raw word showing — the screen says what it
 * got instead of inventing a meaning for it — and both set `unknown`, so a
 * caller that wants to fail loudly can.
 */
// governs: B-b61a072b
export function unknownDisplay(status) {
  const word = typeof status === "string" && status.trim() ? status.trim() : "no status";
  return {
    key: "unknown",
    label: word,
    color: "var(--color-neutral-500)",
    fill: "hollow",
    halo: false,
    glyph: "?",
    unknown: true,
    // True when the controller can write it and only this module is behind.
    controller_knows: Object.hasOwn(TONES, word),
  };
}

/**
 * The display state to draw a thing in.
 *
 * `status` is the controller's own status string. `defect` marks a behavior
 * carrying an open defect report, which overrides its status: section 2 says an
 * open defect draws red whatever else is true of the record.
 */
// governs: B-b61a072b, B-61fd820f
export function displayFor(status, { defect = false } = {}) {
  if (defect) return DISPLAY_STATES.defect;
  if (typeof status !== "string") return unknownDisplay(status);
  const key = STATUS_DISPLAY[status];
  if (!key) return unknownDisplay(status);
  return DISPLAY_STATES[key];
}

/**
 * The colour a thread's line and its collapsed row take, from everything that
 * hangs beneath it.
 *
 * Section 2's order, exactly: any satisfied goal wins, because it is the one
 * state that is waiting on the person reading the screen; then any running;
 * then anything not started, INCLUDING a thread with no goals at all, which is
 * the case the obvious implementation gets wrong by rolling up to green on an
 * empty list; else everything is accepted and it is green.
 *
 * `displays` is the display states of the goals and pending slices beneath the
 * row. Unknown states count as not-started rather than as finished: a row that
 * cannot be read is not a row that is done.
 */
// governs: B-a1b6075a
export function rollup(displays) {
  const keys = (Array.isArray(displays) ? displays : []).map((d) => (d && d.key) || "unknown");
  if (keys.includes("satisfied")) return DISPLAY_STATES.satisfied;
  if (keys.includes("running")) return DISPLAY_STATES.running;
  if (!keys.length) return DISPLAY_STATES.queued;
  const unfinished = ["queued", "unplanned", "held", "defect", "struck", "unknown"];
  if (keys.some((key) => unfinished.includes(key))) return DISPLAY_STATES.queued;
  return DISPLAY_STATES.accepted;
}

/**
 * The origin dot of a thread rooted in a defect rather than in an idea.
 *
 * Section 2: red while the defect is open; once the fix has landed the dot
 * takes the rolled-up colour of its fix goals and the row is labelled "fixed,
 * not accepted" until a person accepts, and "closed" after that.
 */
// governs: B-61fd820f, B-a1b6075a
export function defectOrigin({ defectOpen = true, fixDisplays = [] } = {}) {
  if (defectOpen) return { ...DISPLAY_STATES.defect, note: null };
  const rolled = rollup(fixDisplays);
  const note = rolled.key === "accepted" ? "closed" : "fixed, not accepted";
  return { ...rolled, note };
}

/** The pill order a collapsed branch-map row counts in. */
// governs: B-a1b6075a
export const COLLAPSED_ORDER = ["defect", "satisfied", "running", "queued", "unplanned", "accepted"];

/**
 * Count display states into the collapsed row's number-only pills, in the
 * order section 3.2 fixes. States with no pill of their own (held, struck,
 * unknown) are counted under `queued`, which is what they are to a reader
 * asking what is left.
 */
// governs: B-a1b6075a
export function collapsedCounts(displays) {
  const counts = Object.fromEntries(COLLAPSED_ORDER.map((key) => [key, 0]));
  for (const display of Array.isArray(displays) ? displays : []) {
    const key = (display && display.key) || "unknown";
    if (Object.hasOwn(counts, key)) counts[key] += 1;
    else counts.queued += 1;
  }
  return counts;
}

/**
 * A status dot. `doc` is passed in rather than reached for, so every renderer
 * stays testable without a browser.
 */
// governs: B-b61a072b
export function dot(doc, display) {
  const span = doc.createElement("span");
  span.className = `sc-dot sc-dot-${display.key} sc-fill-${display.fill}${display.halo ? " sc-halo" : ""}`;
  span.style.setProperty("--dot-color", display.color);
  // The word travels with the colour, for a reader who cannot see the hue.
  span.setAttribute("role", "img");
  span.setAttribute("aria-label", display.label);
  span.title = display.label;
  return span;
}

/** A status chip: dot, glyph and the word, never the colour alone. */
// governs: B-b61a072b
export function chip(doc, display, { extra = "" } = {}) {
  const span = doc.createElement("span");
  span.className = `status-chip sc-${display.key}`;
  span.style.setProperty("--chip-color", display.color);
  span.append(dot(doc, display));
  const glyph = doc.createElement("span");
  glyph.className = "sc-glyph";
  glyph.setAttribute("aria-hidden", "true");
  glyph.textContent = display.glyph;
  span.append(glyph);
  const word = doc.createElement("span");
  word.className = "sc-word";
  word.textContent = extra ? `${display.label} · ${extra}` : display.label;
  span.append(word);
  return span;
}

/**
 * The same dot and chip as string markup, for the screens built as strings
 * rather than as nodes. Two renderers for one vocabulary is a place for them
 * to drift, so one test holds these against the DOM pair above field by
 * field: same class, same colour, same word, same glyph.
 */
// governs: B-cd7fdcb3, B-b61a072b
export function dotHtml(display) {
  const halo = display.halo ? " sc-halo" : "";
  const label = escapeHtml(display.label);
  return `<span class="sc-dot sc-dot-${escapeHtml(display.key)} sc-fill-${escapeHtml(display.fill)}${halo}"`
    + ` style="--dot-color: ${escapeHtml(display.color)}" role="img" aria-label="${label}" title="${label}"></span>`;
}

// governs: B-cd7fdcb3, B-b61a072b
export function chipHtml(display, { extra = "" } = {}) {
  const word = extra ? `${display.label} · ${extra}` : display.label;
  return `<span class="status-chip sc-${escapeHtml(display.key)}" style="--chip-color: ${escapeHtml(display.color)}">`
    + `${dotHtml(display)}<span class="sc-glyph" aria-hidden="true">${escapeHtml(display.glyph)}</span>`
    + `<span class="sc-word">${escapeHtml(word)}</span></span>`;
}
