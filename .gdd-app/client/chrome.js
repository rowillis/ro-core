// Process designer: Rodney Willis
// WORK-0007: the top bar every screen carries (section 3.1 of the prototype's
// implementation plan) — the four destinations, the release filter, the
// running chip with its checkpoint countdown, the freshness label and the
// Learn mode toggle.
//
// Every function here takes already-read controller JSON and returns markup or
// a plain value, so the whole bar is testable without a browser. The controller
// is the only source of state: the countdown is computed from the deadline the
// controller's `checkpoint` implies, never from a timer this app starts, so a
// render that happens late still shows the right number.
import { escapeHtml } from "./render.js";

/** The prototype's four destinations, in its order. */
// governs: none
export const NAV = [
  { path: "pipeline", label: "Pipeline" },
  { path: "defects", label: "Defects" },
  { path: "outcomes", label: "Outcomes" },
  { path: "cost", label: "Cost" },
];

/** The release filter's first option: no scoping at all. */
// governs: B-3bec4bbf
export const ALL_WORK = "";

/** A release whose work is over is not something to scope the pipeline to. */
// governs: B-3bec4bbf
const CLOSED_RELEASE_STATES = new Set(["deployed", "cancelled"]);

// governs: none
export function navLinks(activePath) {
  const links = NAV.map((item) => `<a href="#/${item.path}" class="nav ${item.path === activePath ? "current" : ""}"`
    + ` aria-current="${item.path === activePath ? "page" : "false"}">${escapeHtml(item.label)}</a>`).join("");
  return `<nav data-help="nav">${links}</nav>`;
}

/**
 * How many of a release's goals are not finished with the person. `satisfied`
 * counts as unfinished on purpose: a satisfied goal is exactly the one still
 * waiting for someone's OK.
 */
// governs: B-3bec4bbf
export function unfinishedGoals(release) {
  const rollup = release && typeof release.rollup === "object" && release.rollup !== null ? release.rollup : {};
  const members = Number.isFinite(release?.members) ? release.members : (Array.isArray(release?.goals) ? release.goals.length : 0);
  const accepted = Number.isFinite(rollup.accepted) ? rollup.accepted : 0;
  return Math.max(0, members - accepted);
}

/**
 * The filter's options, from the `releases` read. Anything other than an `ok`
 * answer carrying an array of releases yields the one unscoped option, so a
 * refusal narrows the filter rather than taking the bar down.
 */
// governs: B-3bec4bbf
export function releaseOptions(read) {
  const options = [{ id: ALL_WORK, label: "All work", status: null, goals: null }];
  const rows = read && read.ok !== false && Array.isArray(read.releases) ? read.releases : [];
  for (const release of rows) {
    if (typeof release?.id !== "string" || !release.id) continue;
    if (CLOSED_RELEASE_STATES.has(release.status)) continue;
    const unfinished = unfinishedGoals(release);
    if (unfinished === 0) continue;
    options.push({
      id: release.id,
      label: typeof release.title === "string" && release.title ? release.title : release.id,
      status: typeof release.status === "string" ? release.status : "unknown",
      goals: unfinished,
    });
  }
  return options;
}

/** The chip's own text: the selected release, or the unscoped option. */
// governs: B-3bec4bbf
export function selectedOption(options, selectedId) {
  return options.find((option) => option.id === selectedId) || options[0];
}

// governs: B-3bec4bbf
export function releaseChip(options, selectedId) {
  const selected = selectedOption(options, selectedId);
  const items = options.map((option) => {
    const tail = option.id === ALL_WORK ? "" : ` — ${escapeHtml(option.status)}, ${option.goals} ${option.goals === 1 ? "goal" : "goals"} left`;
    return `<option value="${escapeHtml(option.id)}"${option.id === selected.id ? " selected" : ""}>${escapeHtml(option.label)}${tail}</option>`;
  }).join("");
  return `<label class="chip release-chip" data-help="release">
    <span class="chip-label">Release</span>
    <select id="release-filter" aria-label="Scope to one release">${items}</select>
  </label>`;
}

/**
 * The instant the current interval runs out, from the controller's own
 * `remaining_ms` at the moment that read came back. A checkpoint whose timing
 * the controller cannot state has no deadline here either — this app does not
 * invent one.
 */
// governs: B-3bdd4d02
export function checkpointDeadline(checkpoint, readAtMs) {
  if (!checkpoint || typeof checkpoint !== "object") return null;
  if (!Number.isFinite(checkpoint.remaining_ms)) return null;
  if (!Number.isFinite(readAtMs)) return null;
  return readAtMs + checkpoint.remaining_ms;
}

// governs: B-3bdd4d02
const MINUTE = 60_000;

/** `h:mm:ss`, floored, never negative. */
// governs: B-3bdd4d02
export function clockText(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

/**
 * The countdown, computed against the deadline rather than a local timer, so
 * it cannot drift and a tab that slept wakes up correct. Orange under thirty
 * minutes, red once it is due.
 */
// governs: B-3bdd4d02
export function countdown(deadlineMs, nowMs) {
  if (!Number.isFinite(deadlineMs) || !Number.isFinite(nowMs)) {
    return { known: false, due: false, text: "checkpoint time unknown", tone: "unknown" };
  }
  const left = deadlineMs - nowMs;
  if (left <= 0) return { known: true, due: true, text: "0:00:00", tone: "due" };
  return { known: true, due: false, text: clockText(left), tone: left < 30 * MINUTE ? "soon" : "ample" };
}

/**
 * "Read 2s ago". A read whose time is unknown says so rather than claiming
 * this instant.
 */
// governs: none
export function freshness(readAtMs, nowMs) {
  if (!Number.isFinite(readAtMs) || !Number.isFinite(nowMs)) return "Not read yet";
  const seconds = Math.max(0, Math.floor((nowMs - readAtMs) / 1000));
  if (seconds < 60) return `Read ${seconds}s ago`;
  if (seconds < 3600) return `Read ${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `Read ${Math.floor(seconds / 3600)}h ago`;
  return `Read ${Math.floor(seconds / 86400)}d ago`;
}

// governs: none
export function freshnessLabel(readAtMs, nowMs) {
  return `<span class="freshness" id="freshness" data-help="read">${escapeHtml(freshness(readAtMs, nowMs))}</span>`;
}

/**
 * Session state, stretch number, how many goals are running, and the
 * countdown. With no checkpoint in the read the chip says the session is not
 * running rather than drawing a clock over nothing.
 */
// governs: B-3bdd4d02
export function runningChip({ checkpoint, activeGoals = 0, runningGoal = null, deadline = null, now = null } = {}) {
  if (!checkpoint || typeof checkpoint !== "object") {
    return `<span class="chip running-chip idle" data-help="running">No session running</span>`;
  }
  const state = typeof checkpoint.state === "string" ? checkpoint.state : "unknown";
  const stretch = Number.isFinite(checkpoint.stretch) ? `stretch ${checkpoint.stretch}` : "stretch unknown";
  const clock = countdown(deadline, now);
  const goals = `${activeGoals} ${activeGoals === 1 ? "goal" : "goals"}`;
  const href = typeof runningGoal === "string" && runningGoal ? `#/goal/${encodeURIComponent(runningGoal)}` : null;
  const body = `<span class="chip-label">${escapeHtml(state)}</span>`
    + `<span class="chip-part">${escapeHtml(stretch)}</span>`
    + `<span class="chip-part">${escapeHtml(goals)}</span>`
    + `<span class="chip-part countdown tone-${clock.tone}"${clock.known ? ` data-deadline="${deadline}"` : ""}>${escapeHtml(clock.text)}</span>`;
  const classes = `chip running-chip state-${escapeHtml(state)}${clock.due ? " due" : ""}`;
  return href
    ? `<a class="${classes}" href="${href}" data-help="running">${body}</a>`
    : `<span class="${classes}" data-help="running">${body}</span>`;
}

// governs: none
export function learnToggle(on = false) {
  // `data-learn-exit` is what lets this button turn Learn mode back off:
  // while it is on, Learn mode suppresses every click except the ones marked
  // as its exits, so without the mark the only way out would be Esc.
  return `<button type="button" id="learn-toggle" class="learn-toggle${on ? " current" : ""}"`
    + ` aria-pressed="${on ? "true" : "false"}" aria-label="Learn mode" data-learn-exit data-help="learn">?</button>`;
}

/** The whole bar, in the prototype's left-to-right order. */
// governs: none
export function topBar({
  active = "pipeline", releases = null, selectedRelease = ALL_WORK,
  checkpoint = null, activeGoals = 0, runningGoal = null, readAt = null, now = null,
  learnOn = false, extra = "",
} = {}) {
  const options = releaseOptions(releases);
  const deadline = checkpointDeadline(checkpoint, readAt);
  return navLinks(active)
    + releaseChip(options, selectedRelease)
    + runningChip({ checkpoint, activeGoals, runningGoal, deadline, now })
    + freshnessLabel(readAt, now)
    + extra
    + learnToggle(learnOn);
}
