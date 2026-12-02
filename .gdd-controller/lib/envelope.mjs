// Process designer: Rodney Willis
// The operating envelope: the environments, inputs and acceptable outputs a
// certification is judged inside. The repository envelope is
// `.gdd/envelope.json` (written only by `gdd envelope set --approved-by`), or
// the bundled default when that file is absent; a goal may carry a delta on
// it. This module reads both, parses entries, resolves the effective
// envelope, renders it for a brief, and reads back what a reviewer lists
// under a recognized heading: out-of-envelope notes and scope gaps. It
// writes nothing.
import { join } from "node:path";
import { existsSync, fail, fingerprint, paths, readJson, stable } from "./core.mjs";
import { validateAgainst } from "./schema.mjs";
import { compareInstants, compareTimestamps } from "./timestamp.mjs";

// governs: none
export const ENVELOPE_SCHEMA = "envelope.schema.json";

/** The four areas, in the order the brief groups them. */
// governs: B-51a3dd7d
export const ENVELOPE_AREAS = ["platform", "environment", "input", "output"];

// governs: B-51a3dd7d
export const ENVELOPE_ID = /^ENV-[a-z0-9-]+$/;

/**
 * One entry from `'ENV-id|area|statement'`: exactly two `|`, an id of the
 * form ENV-[a-z0-9-]+, a known area, a non-empty statement. Anything else
 * refuses `invalid_value` naming the flag and the value.
 */
// governs: B-51a3dd7d, B-4ea7e460
export function parseEnvelopeEntry(value, flag) {
  const text = value === true ? "" : String(value ?? "");
  const parts = text.split("|");
  if (parts.length !== 3) {
    fail("invalid_value", `--${flag} takes 'ENV-id|area|statement' with exactly two '|': ${text}`, { flag: `--${flag}`, value: text });
  }
  return checkedEntry({ id: parts[0].trim(), area: parts[1].trim(), statement: parts[2].trim() }, `--${flag}`, text);
}

/** An entry whose three fields are already split, checked the way a flag's is. */
// governs: B-51a3dd7d, B-4ea7e460
function checkedEntry(entry, where, text) {
  if (!ENVELOPE_ID.test(entry.id)) fail("invalid_value", `${where}: the id must be ENV- followed by lowercase letters, digits or dashes: ${text}`, { flag: where, value: text });
  if (!ENVELOPE_AREAS.includes(entry.area)) fail("invalid_value", `${where}: the area must be one of ${ENVELOPE_AREAS.join(", ")}: ${text}`, { flag: where, value: text });
  if (!entry.statement) fail("invalid_value", `${where}: the statement is empty: ${text}`, { flag: where, value: text });
  return { id: entry.id, area: entry.area, statement: entry.statement };
}

// governs: B-51a3dd7d
export function defaultEnvelopePath(processRoot) {
  return join(processRoot, "controller", "default-envelope.json");
}

/** An envelope file read and checked against the schema, or `malformed_envelope`. */
// governs: B-51a3dd7d
function readEnvelopeFile(processRoot, path, label) {
  let envelope;
  try {
    envelope = readJson(path);
  } catch (error) {
    fail("malformed_envelope", `${label} is not readable JSON: ${error.message}`, { path: label });
  }
  const errors = validateAgainst(processRoot, ENVELOPE_SCHEMA, envelope, label);
  const ids = (envelope?.entries || []).map((entry) => entry.id);
  if (new Set(ids).size !== ids.length) errors.push(`${label}: entry ids must be unique`);
  if (errors.length) fail("malformed_envelope", `${label} does not match ${ENVELOPE_SCHEMA}`, { path: label, errors });
  return envelope;
}

/**
 * The repository envelope: `.gdd/envelope.json` when it exists, otherwise the
 * bundled default. Never refuses for a missing file (CON-0003); a present but
 * malformed one refuses `malformed_envelope`.
 */
// governs: B-51a3dd7d
export function repositoryEnvelope(processRoot, workspace) {
  const path = paths.envelope(workspace);
  if (existsSync(path)) {
    return { source: "repository", entries: readEnvelopeFile(processRoot, path, ".gdd/envelope.json").entries };
  }
  return { source: "bundled-default", entries: readEnvelopeFile(processRoot, defaultEnvelopePath(processRoot), "controller/default-envelope.json").entries };
}

/** How many entries a goal delta holds; zero for none. */
// governs: B-3968c610
export function goalDeltaSize(delta) {
  if (!delta) return 0;
  return (delta.narrow || []).length + (delta.widen || []).length + (delta.remove || []).length;
}

// governs: B-aaab58b8
function byAreaThenId(left, right) {
  const area = ENVELOPE_AREAS.indexOf(left.area) - ENVELOPE_AREAS.indexOf(right.area);
  return area || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
}

/**
 * Effective = repository entries, less the goal's `remove` ids, with `widen`
 * entries replacing a repository entry of the same id or appended, then
 * `narrow` entries (also replacing on a matching id) appended. Each carries
 * its `origin`: `repo`, `goal: widen` or `goal: narrow`. Ordered by area,
 * then id.
 */
// governs: B-aaab58b8
export function effectiveEnvelope(base, delta) {
  const removed = new Set(delta?.remove || []);
  const byId = new Map();
  for (const entry of base.entries) if (!removed.has(entry.id)) byId.set(entry.id, { ...entry, origin: "repo" });
  for (const entry of delta?.widen || []) byId.set(entry.id, { ...entry, origin: "goal: widen" });
  for (const entry of delta?.narrow || []) byId.set(entry.id, { ...entry, origin: "goal: narrow" });
  return [...byId.values()].sort(byAreaThenId);
}

/**
 * The brief's Operating envelope section for a goal, and the ids it lists:
 * a header naming the source and the goal delta, then one line per entry
 * with its area, id, statement and origin.
 */
// governs: B-aaab58b8
export function envelopeBriefSection(processRoot, workspace, goal) {
  const base = repositoryEnvelope(processRoot, workspace);
  const delta = goal?.envelope || null;
  const entries = effectiveEnvelope(base, delta);
  const size = goalDeltaSize(delta);
  const lines = [
    `Operating envelope (source: ${base.source}; goal delta: ${size ? `${size} ${size === 1 ? "entry" : "entries"}` : "none"}):`,
    ...entries.map((entry) => `- [${entry.area}] ${entry.id} — ${entry.statement} (${entry.origin})`),
  ];
  return { lines, ids: entries.map((entry) => entry.id), source: base.source, entries };
}

/** The heading a reviewer writes its out-of-envelope notes under. */
// governs: B-81af7f1c
export const OUT_OF_ENVELOPE_HEADING = "Out of envelope (non-blocking)";

/** The heading a reviewer writes its scope gaps under. */
// governs: B-1f2cb8d1
export const SCOPE_GAPS_HEADING = "Scope gaps (for decision)";

/** The heading a reviewer writes a real but non-blocking defect under. */
// governs: B-31af6fc8
export const MINOR_FINDINGS_HEADING = "Minor findings (non-blocking)";

/** The heading a reviewer writes a wording or precision note under. */
// governs: B-2509674a
export const NOTES_HEADING = "Notes (non-blocking)";

/** The heading a reviewer writes a correction to an item's wording under. */
// governs: B-5ee48c5d
export const WORDING_CORRECTIONS_HEADING = "Wording corrections";

/** A reviewer's `AMENDMENT <event>: SERVES | DOES NOT SERVE` answer line. */
// governs: B-6b88b770
export const AMENDMENT_VERDICT_LINE = /^\s*AMENDMENT\s+(EVT-\d+)\s*:\s*(SERVES|DOES NOT SERVE)\b\s*[—-]?\s*(.*)$/;

/**
 * Every heading a reviewer's list may stand under. Each one ends the section
 * before it, whatever markdown surrounds it and whether or not a blank line
 * precedes it, so a line is read under its own heading and under no other.
 */
// governs: B-81af7f1c, B-1f2cb8d1, B-31af6fc8, B-2509674a, B-5ee48c5d
// governs: B-6b88b770
export const REVIEWER_HEADINGS = [
  "Process followed",
  "Evidence traced",
  "Gaps routed back",
  OUT_OF_ENVELOPE_HEADING,
  SCOPE_GAPS_HEADING,
  MINOR_FINDINGS_HEADING,
  NOTES_HEADING,
  WORDING_CORRECTIONS_HEADING,
];

/**
 * Which of `REVIEWER_HEADINGS` a line is, in any letter case and with any
 * `*`, `_`, `#`, backtick or `>` around it, and the text after it on the same
 * line (past an optional colon); null when the line opens with none of them.
 * A misspelled heading is no heading: reading near-matches would be guessing.
 */
// governs: B-81af7f1c, B-1f2cb8d1
function reviewerHeading(raw) {
  for (const heading of REVIEWER_HEADINGS) {
    const end = headingEnd(raw, heading);
    if (end === -1) continue;
    const rest = raw.slice(end).replace(/^[*_`]*\s*:?\s*/, "").trim();
    return { heading, rest: /^[\s*_#`:]*$/.test(rest) ? "" : unwrap(rest) };
  }
  return null;
}

/**
 * Where `heading` ends in `raw`, or -1: one walk over the line as written,
 * skipping the markup characters `*`, `_`, `#`, backtick and `>` before the
 * heading and between its characters, and matching every other character
 * case-insensitively. Nothing after the heading is read here, so the text
 * that follows it on the line is cut from the line untouched: stripping
 * markup from the whole line turned foo_bar.md into foobar.md.
 */
// governs: B-81af7f1c, B-1f2cb8d1
function headingEnd(raw, heading) {
  const markup = /[*_#`>]/;
  let at = 0;
  while (at < raw.length && (markup.test(raw[at]) || /\s/.test(raw[at]))) at += 1;
  const wanted = heading.toLowerCase();
  for (let index = 0; index < wanted.length; index += 1) {
    while (at < raw.length && markup.test(raw[at]) && raw[at] !== wanted[index]) at += 1;
    if (at >= raw.length || raw[at].toLowerCase() !== wanted[index]) return -1;
    at += 1;
  }
  return at;
}

/**
 * Closed owner prefixes for `Gaps routed back`: plain or backticked
 * `gates:`, `coder:` or `reviewer:` followed by nonempty text.
 */
// governs: B-6b88b770
const GAP_OWNER_LINE = /^`?(gates|coder|reviewer)(?::`|`:|:)\s*(\S[\s\S]*)$/;

/**
 * Explicit owner-like prefixes (empty/wrong-case recognized owners or unknown
 * lowercase `word:` tags) stay standalone unreadable entries rather than
 * attaching as continuation prose (Rule 17).
 */
// governs: B-6b88b770
function isExplicitGapOwnerPrefix(text) {
  if (/^`?(?:gates|coder|reviewer)(?::`|`:|:)(?:\s|$)/i.test(text)) return true;
  return /^`?[a-z][a-z0-9_-]*(?::`|`:|:)(?!\/\/)(?:\s|$)/.test(text);
}

/**
 * Parse a recognized `gates:`, `coder:` or `reviewer:` gap entry, or return
 * `{ owner: "person", text, unreadable: true }`.
 */
// governs: B-6b88b770
export function parseGapOwner(text) {
  const value = String(text ?? "");
  const match = GAP_OWNER_LINE.exec(value);
  return match ? { owner: match[1], text: match[2] } : { owner: "person", text: value, unreadable: true };
}

/**
 * The entries a reviewer wrote under `heading` (one of `REVIEWER_HEADINGS`),
 * preserving raw line, indentation, bullet status, blank-line separation, and
 * heading section number for callers that fold multi-line items.
 */
// governs: B-81af7f1c, B-1f2cb8d1, B-7f9798fe, B-6b88b770, B-09eddbde
function reviewerSectionEntries(stdout, heading, { isItem = () => false, proseAfterGapEnds = true } = {}) {
  const entries = [];
  let inside = false;
  let gap = false;
  let afterAmendment = false;
  let section = 0;
  for (const raw of reviewerCommentaryLines(stdout)) {
    const opened = reviewerHeading(raw);
    if (opened) {
      inside = opened.heading === heading;
      gap = false;
      afterAmendment = false;
      if (inside) {
        section += 1;
        if (opened.rest && !isNone(opened.rest)) {
          entries.push({ text: opened.rest, raw: opened.rest, bullet: false, indent: 0, afterBlank: false, afterAmendment: false, section });
        }
      }
      continue;
    }
    if (!inside) continue;
    if (!raw.trim()) { gap = true; continue; }
    if (/^\s*#/.test(raw) || /^\s*VERDICT\s*:/i.test(raw)) { inside = false; continue; }
    // An amendment verdict is its own answer, read by auxiliaryObservations,
    // never an item of whatever list it happens to follow.
    if (AMENDMENT_VERDICT_LINE.test(raw)) { afterAmendment = true; continue; }
    // A code-fence line is formatting around the section, never an item of it,
    // whatever its info string holds. A backtick fence's info string holds no
    // backtick (CommonMark), so a line like ```x``` is inline code, an entry.
    if (/^\s*(?:`{3,}[^`]*|~{3,}.*)$/.test(raw)) continue;
    const bulletMatch = /^\s*(?:[-*+]|\d+[.)])\s+/.exec(raw);
    const bullet = Boolean(bulletMatch);
    const indent = (raw.match(/^[ \t]*/) || [""])[0].replace(/\t/g, "  ").length;
    const text = unwrap((bulletMatch ? raw.slice(bulletMatch[0].length) : raw).trim());
    if (proseAfterGapEnds && !bullet && !isItem(text) && gap) { inside = false; continue; }
    const afterBlank = gap;
    const prevAmendment = afterAmendment;
    gap = false;
    afterAmendment = false;
    if (!text || isNone(text)) continue;
    entries.push({ text, raw, bullet, indent, afterBlank, afterAmendment: prevAmendment, section });
  }
  return entries;
}

/**
 * The lines a reviewer wrote under `heading` (one of `REVIEWER_HEADINGS`),
 * each as text with its list marker and whole-line emphasis removed. Every
 * list item is a line, however it ends, and so is a line `isItem` accepts; a
 * line of other prose directly under one is a line too. Blank lines between
 * them do not end the list. It ends at another recognized heading, a
 * markdown heading, a VERDICT line, or a line of other prose after a blank
 * line. A `(none)` line is no line. Several such headings are all read.
 */
// governs: B-81af7f1c, B-1f2cb8d1, B-7f9798fe
// governs: B-6b88b770, B-09eddbde
export function reviewerSectionLines(stdout, heading, options = {}) {
  return reviewerSectionEntries(stdout, heading, options).map((entry) => entry.text);
}

/**
 * Read `Gaps routed back` entries, attaching indented continuations and
 * non-owner prose beneath a preceding recognized `gates:`, `coder:` or
 * `reviewer:` gap while resetting at amendment verdicts or section changes and
 * leaving leading/standalone or top-level unknown/empty prefixes separate.
 */
// governs: B-6b88b770
export function routedGapLines(stdout) {
  const gaps = [];
  let active = false;
  let activeIndent = 0;
  let activeSection = 0;
  for (const entry of reviewerSectionEntries(stdout, "Gaps routed back", { proseAfterGapEnds: false })) {
    if (AMENDMENT_VERDICT_LINE.test(entry.text)) {
      active = false;
      activeIndent = 0;
      continue;
    }
    if (entry.afterAmendment || entry.section !== activeSection) {
      active = false;
      activeIndent = 0;
    }
    if (active && entry.indent > activeIndent) {
      gaps[gaps.length - 1] += `\n${entry.raw.trim()}`;
      continue;
    }
    if (GAP_OWNER_LINE.test(entry.text)) {
      gaps.push(entry.text);
      active = true;
      activeIndent = entry.indent;
      activeSection = entry.section;
      continue;
    }
    const isSiblingBullet = entry.bullet && entry.indent <= activeIndent;
    const isUnknownOwner = isExplicitGapOwnerPrefix(entry.text);
    const isSeparatedProse = !entry.bullet && entry.afterBlank && entry.indent <= activeIndent;
    if (active && !isSiblingBullet && !isUnknownOwner && !isSeparatedProse) {
      gaps[gaps.length - 1] += `\n${entry.raw.trim()}`;
      continue;
    }
    gaps.push(entry.text);
    active = false;
    activeIndent = 0;
  }
  return gaps;
}

/** Whole-line report delimiters and their payload are never auxiliary prose. */
// governs: B-7f9798fe
export function reviewerCommentaryLines(stdout) {
  const lines = [];
  let framed = false;
  for (const raw of String(stdout || "").split(/\r?\n/)) {
    if (raw.endsWith("GDD_REPORT_BEGIN")) {
      framed = true;
      const lead = raw.slice(0, -"GDD_REPORT_BEGIN".length);
      if (lead.trim()) lines.push(lead);
      continue;
    }
    if (raw === "GDD_REPORT_END") { framed = false; continue; }
    if (!framed) lines.push(raw);
  }
  return lines;
}

/**
 * The lines a reviewer wrote under an `Out of envelope (non-blocking)`
 * heading, as `{ entry_id, text }`: `entry_id` is the ENV id the line starts
 * with when it is one of `knownIds`, else null. Read by
 * `reviewerSectionLines`, with a line opening with an ENV id (emphasis
 * around it or not) counted as a note however it ends.
 */
// governs: B-81af7f1c
export function outOfEnvelopeNotes(stdout, knownIds = []) {
  const known = new Set(knownIds);
  return reviewerSectionLines(stdout, OUT_OF_ENVELOPE_HEADING, { isItem: (text) => /^ENV-[a-z0-9-]+/.test(text) })
    .map((text) => noteFrom(text, known));
}

/**
 * The lines a reviewer wrote under a `Scope gaps (for decision)` heading:
 * input an ordinary user would supply that the brief's Input forms leave
 * out. Each raises a decision when the certification evidence is recorded.
 */
// governs: B-1f2cb8d1
export function scopeGaps(stdout) {
  // Prose after a blank line is still a gap here: a dropped gap closes the
  // goal unasked, while a stray line only asks a person one question more.
  return reviewerSectionLines(stdout, SCOPE_GAPS_HEADING, { proseAfterGapEnds: false });
}

/**
 * The lines a reviewer wrote under a `Minor findings (non-blocking)` heading:
 * real defects that are not blocking. `certify run` records each as a
 * non-blocking finding naming the round; none changes the verdict.
 */
// governs: B-31af6fc8
export function minorFindings(stdout) {
  return reviewerSectionLines(stdout, MINOR_FINDINGS_HEADING);
}

/**
 * The lines a reviewer wrote under a `Notes (non-blocking)` heading, kept on
 * the receipt and the certification evidence for a person to read.
 */
// governs: B-2509674a
export function reviewerNotes(stdout) {
  return reviewerSectionLines(stdout, NOTES_HEADING);
}

/**
 * One wording-correction line, read in its one closed form: an id `SC-` or
 * `CON-` and four digits, or the word `Outcome`; then `same meaning` or
 * `changes meaning` in any letter case; then one double-quoted string holding
 * at least one character and no double quote, ending the line. The three
 * parts are separated by whitespace, or by one colon, comma, hyphen, en dash
 * or em dash with optional whitespace around it. A line in any other shape
 * is read as `changes meaning`, with no id and no proposal, and kept as
 * written: the mark decides whether a person is asked, so it is never
 * guessed.
 */
// governs: B-5ee48c5d
export function wordingCorrectionLine(text) {
  const separator = "(?:\\s*[:,\\u2013\\u2014-]\\s*|\\s+)";
  const form = new RegExp(`^(SC-\\d{4}|CON-\\d{4}|Outcome)${separator}(same meaning|changes meaning)${separator}"([^"]+)"$`, "i");
  const match = form.exec(text);
  if (!match || !/^(?:SC-\d{4}|CON-\d{4}|Outcome)$/.test(match[1])) {
    return { text, readable: false, subject_id: null, mark: "changes meaning", proposed: null };
  }
  return { text, readable: true, subject_id: match[1], mark: match[2].toLowerCase(), proposed: match[3] };
}

/**
 * The lines a reviewer wrote under a `Wording corrections` heading, each read
 * by `wordingCorrectionLine`. A line opening with `SC-nnnn`, `CON-nnnn` or
 * `Outcome` at a word boundary counts however it ends, after a blank line or
 * not, so a malformed one is kept as unreadable and raises a decision rather
 * than being dropped; other prose after a blank line ends the section.
 */
// governs: B-5ee48c5d
export function wordingCorrections(stdout) {
  return reviewerSectionLines(stdout, WORDING_CORRECTIONS_HEADING, { isItem: (text) => /^(?:SC-\d{4}|CON-\d{4}|Outcome)\b/.test(text) })
    .map(wordingCorrectionLine);
}

/**
 * The verdict a reviewer answered: `PASS` or `FAIL` when stdout holds whole
 * lines reading `VERDICT: PASS` or `VERDICT: FAIL` (surrounding whitespace
 * allowed), and null when it holds none. Lines that disagree answer `FAIL`:
 * a reply that wrote a failing verdict anywhere is never read as a pass.
 */
// governs: B-41da9943
export function reviewerVerdict(stdout) {
  const found = new Set();
  for (const raw of String(stdout || "").split(/\r?\n/)) {
    const match = /^\s*VERDICT:\s*(PASS|FAIL)\s*$/.exec(raw);
    if (match) found.add(match[1]);
  }
  if (!found.size) return null;
  return found.has("FAIL") ? "FAIL" : "PASS";
}

/**
 * The criterion, constraint and work ids a reviewer marked NOT MET: every
 * `SC-`, `CON-` or `WORK-` id with four digits on a line holding the words
 * `NOT MET`, in first-seen order. A line that names an id beside a MET item
 * marks it too; over-reading only makes a round harder to contest away.
 */
// governs: B-41da9943
export function notMetIds(stdout) {
  const ids = [];
  for (const raw of String(stdout || "").split(/\r?\n/)) {
    if (!/\bNOT\s+MET\b/.test(raw)) continue;
    for (const match of raw.matchAll(/\b(?:SC|CON|WORK)-\d{4}\b/g)) if (!ids.includes(match[0])) ids.push(match[0]);
  }
  return ids;
}

/** A line saying the list is empty: `(none)`, `none`, `none.`. */
// governs: B-81af7f1c, B-1f2cb8d1
function isNone(text) {
  return /^\(?none\)?\.?$/i.test(text);
}

/** A note with the emphasis wrapped around it as a whole (`**…**`, `_…_`, a code span) removed. */
// governs: B-81af7f1c
function unwrap(text) {
  const wrapped = /^([*_`]+)(.+?)\1$/.exec(text);
  return wrapped ? wrapped[2].trim() : text;
}

/**
 * Every out-of-envelope note recorded on a goal's evidence, oldest round
 * first, each as `{ evidence_id, subject_id, recorded_at, entry_id, text }`.
 * What `goal.md` and `gdd status` list for a person; nothing reads it as a
 * gate.
 */
// governs: B-81af7f1c
export function recordedOutOfEnvelopeNotes(graph) {
  return (graph?.nodes || [])
    .filter((node) => node.type === "evidence" && Array.isArray(node.attributes?.out_of_envelope))
    .sort((left, right) => compareInstants(left.created_at, right.created_at) ?? compareTimestamps(left.created_at, right.created_at))
    .flatMap((node) => node.attributes.out_of_envelope.map((note) => ({
      evidence_id: node.id, subject_id: node.attributes.subject_id ?? null, recorded_at: node.created_at,
      entry_id: note?.entry_id ?? null, text: String(note?.text ?? ""),
    })));
}

// governs: B-81af7f1c
function noteFrom(text, known) {
  const match = /^[`*_]*(ENV-[a-z0-9-]+)/.exec(text);
  return { entry_id: match && known.has(match[1]) ? match[1] : null, text };
}

// governs: B-1f2cb8d1, B-5ee48c5d
const CANONICAL_DECISION_KINDS = new Set(["scope_gap", "wording_correction"]);
// governs: B-1f2cb8d1, B-5ee48c5d
const PRESERVED_DECISION_TOKENS = /(--[A-Za-z0-9][A-Za-z0-9_-]*|[^\s`]*\/[^\s`]*|\b(?:[A-Z]{2,}-[A-Za-z0-9-]+|[BOT]-[0-9a-f]{8})\b)/g;

/**
 * Canonicalize decision prose for duplicate suppression across certification rounds:
 * strip paired inline backtick delimiters while preserving inner spans, identifiers,
 * slash paths, `--flags` and numbers verbatim, collapse ASCII whitespace, strip an
 * optional trailing period outside code spans, and case-fold prose words.
 */
// governs: B-1f2cb8d1, B-5ee48c5d
export function canonicalDecisionText(raw) {
  if (typeof raw !== "string") return "";
  const normalized = raw.normalize("NFC").trim();
  const parts = normalized.split(/(`[^`]*`)/g);
  const merged = [];
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index];
    if (index % 2 === 1) {
      const inner = part.slice(1, -1);
      if (inner) merged.push({ code: true, text: inner });
    } else if (merged.length && !merged[merged.length - 1].code) {
      merged[merged.length - 1].text += part;
    } else {
      merged.push({ code: false, text: part });
    }
  }
  return merged.map((entry, index) => {
    if (entry.code) return entry.text;
    let text = entry.text.replace(/[ \t\r\n]+/g, " ");
    if (index === 0) text = text.trimStart();
    if (index === merged.length - 1) text = text.trimEnd().replace(/\.$/, "").trimEnd();
    return text.split(PRESERVED_DECISION_TOKENS)
      .map((chunk, chunkIndex) => (chunkIndex % 2 === 1 ? chunk : chunk.toLowerCase()))
      .join("");
  }).join("").trim();
}

/**
 * Compute the closed deduplication key for a certifier-raised decision: canonicalized prose
 * for `scope_gap`, verbatim `(subject_id, proposed)` for readable `wording_correction` items,
 * or canonicalized line fallback for unreadable wording items; unknown kinds refuse loudly.
 */
// governs: B-1f2cb8d1, B-5ee48c5d
export function canonicalDecisionKey(kind, payload) {
  if (!CANONICAL_DECISION_KINDS.has(kind)) {
    fail("invalid_value", `unrecognized decision canonicalization kind: ${String(kind)}`, { kind });
  }
  if (kind === "scope_gap") {
    return stable(["scope_gap", canonicalDecisionText(payload)]);
  }
  const rawText = typeof payload === "string" ? payload : payload?.text;
  const subjectId = typeof payload?.subject_id === "string" && payload.subject_id ? payload.subject_id : null;
  const proposed = typeof payload?.proposed === "string" ? payload.proposed : null;
  if (subjectId && proposed !== null) {
    return stable(["wording_correction", subjectId, proposed]);
  }
  return stable(["wording_correction_unreadable", canonicalDecisionText(rawText)]);
}

/** An `ENV-` id given to a remove flag, trimmed and checked. */
// governs: B-4ea7e460, B-3968c610
export function envelopeIdFrom(value, flag) {
  const id = String(value).trim();
  if (!ENVELOPE_ID.test(id)) fail("invalid_value", `--${flag} takes an id of the form ENV-[a-z0-9-]+: ${value}`, { flag: `--${flag}`, value: String(value) });
  return id;
}

/**
 * An id a goal envelope delta names more than once refuses `invalid_value`:
 * twice across its narrow and widen entries, removed twice, or both removed
 * and restated.
 */
// governs: B-3968c610
export function refuseEnvelopeIdTwice(delta) {
  const named = [...(delta.narrow || []), ...(delta.widen || [])].map((entry) => entry.id);
  const twice = named.find((id, index) => named.indexOf(id) !== index);
  if (twice) fail("invalid_value", `${twice} is named more than once across the goal envelope's narrow and widen entries`, { entry_id: twice });
  const removed = delta.remove || [];
  const removedTwice = removed.find((id, index) => removed.indexOf(id) !== index);
  if (removedTwice) fail("invalid_value", `${removedTwice} is removed more than once by the goal envelope`, { entry_id: removedTwice });
  const both = removed.find((id) => named.includes(id));
  if (both) fail("invalid_value", `${both} is both removed and restated by the goal envelope; supply one`, { entry_id: both });
}

/** What the goal node records of the goal envelope: its delta, without who approved it or when. */
// governs: B-3968c610
export function envelopeFingerprintOf(envelope) {
  return fingerprint({ narrow: envelope.narrow || [], widen: envelope.widen || [], remove: envelope.remove || [] });
}
