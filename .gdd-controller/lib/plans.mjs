// Process designer: Rodney Willis
// Plan documents: where an outcome is worked out before a goal exists.
// A plan is markdown a person edits, so this module owns only the parts that
// must not vary between two readings — the file name, the title, the status
// callout, and the three section headings. The prose inside a section belongs
// to whoever is writing it, and the controller never rewrites it.
import { accessSync, constants as fsConstants, lstatSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { existsSync, fail, paths, posixRelative, readText, readdirSync, slug, withinRoot } from "./core.mjs";
import { createHash } from "node:crypto";
import { nfc } from "./grant.mjs";
import { ENVELOPE_AREAS, ENVELOPE_ID } from "./envelope.mjs";

/**
 * How far the *document* is drafted. Orthogonal to disposition, which says
 * whether the *work* is still alive. A parked plan can still be Specifying —
 * its sections did not un-draft.
 *
 * Converted is the 1:1 simple path (`plan to-goal`). Closed is a stream plan
 * that emitted one or more goals and whose remainder is finished. Dropped is
 * a disposition, not a status.
 */
// governs: none
export const PLAN_STATUSES = ["Planning", "Specifying", "Converted", "Closed"];
// governs: none
export const PLAN_DISPOSITIONS = ["Parked", "Dropped"];
// governs: B-fc5f9022
export const PLAN_TERMINAL = ["Converted", "Closed"];

/**
 * The three levels of specificity, in the order a plan acquires them. `key`
 * is the internal identity every predicate, drafted-check, and callout is
 * keyed on, and never changes regardless of which heading set is on the
 * page. `title` is the heading an idea-rooted plan uses for the slot;
 * `alias` is the heading a defect-rooted plan uses for the same slot — the
 * same three levels of specificity, named for diagnosing a defect instead of
 * conceiving a feature.
 */
// governs: B-cb5aaf7e, B-08b1243d, B-c27a79f0
export const PLAN_SECTIONS = [
  {
    key: "concept",
    title: "Concept",
    alias: "Diagnosis",
    hint: "the broad statement of what the goal should produce, with an architecture diagram of the parts it touches",
  },
  {
    key: "workflows",
    title: "Workflows",
    alias: "Fix",
    hint: "the user journeys, actors, visible outcomes, access boundaries, approvals, handoffs, and next actions, drawn as Mermaid workflow and sequence diagrams (or one line saying why none helps)",
  },
  {
    key: "specifications",
    title: "Specifications",
    alias: "Verification",
    hint: "formulas, scoring rules, source and evidence inventories, data contracts, integrations, API behaviour, detailed permissions, retention, SLOs, acceptance criteria, state, data-flow, or entity diagrams where they clarify, and the Keep / Replace / Amend / Establish behavior buckets in the subsection below",
  },
];

/** The underline beneath a document title, shared by plans and projections. */
// governs: none
export const RULE = "=".repeat(79);
// governs: none
const PLACEHOLDER_PREFIX = "_Not drafted yet";
// governs: none
const placeholder = (section) => `${PLACEHOLDER_PREFIX} — ${section.hint}._`;

/** Minor words stay lowercase inside a title, never at either end. */
// governs: none
const MINOR_WORDS = new Set([
  "a", "an", "and", "as", "at", "but", "by", "for", "from", "in", "nor",
  "of", "on", "or", "per", "the", "to", "via", "with",
]);

/** Title Case for the heading. A word that already carries an interior capital — OAuth, API, gRPC — keeps its own shape. */
// governs: none
export function titleCase(name) {
  const words = String(name).trim().split(/\s+/).filter(Boolean);
  if (!words.length) fail("missing_argument", "a plan needs a name");
  return words
    .map((word, index) => {
      if (/[A-Z]/.test(word.slice(1))) return word;
      const lower = word.toLowerCase();
      if (index > 0 && index < words.length - 1 && MINOR_WORDS.has(lower)) return lower;
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join(" ");
}

/** `YYYY-MM-short-description.md`, from the controller's timestamp and the plan name. */
// governs: B-48db3341, B-b42083b5
export function planFileName(now, name) {
  return `${String(now).slice(0, 7)}-${slug(name)}.md`;
}

/**
 * The document a new plan starts as: title, callout, first section, and the
 * rest still to write. An idea-rooted plan names `idea` and gets the Concept
 * heading set; a defect-rooted plan names `resolves` (the behaviors it will
 * make true again) and gets the Diagnosis heading set instead. The two roots
 * are mutually exclusive — a caller passes at most one — and `concept` seeds
 * the first section's body for either kind (a defect plan's `--diagnosis`
 * text arrives through the same parameter); when it is absent the section is
 * left undrafted like any other.
 */
// governs: B-278b034b, B-8a1bde7b, B-80aec9c3, B-cb38097d, B-f6c1eb0b, B-48db3341
export function renderPlan({ name, concept = null, idea = null, resolves = null, now, priority = null, outcomes = null }) {
  const defectRooted = Boolean(resolves && resolves.length);
  const meta = [
    `> Status: ${PLAN_STATUSES[0]}`,
    ...(idea ? [`> Idea: ${idea}`] : []),
    ...(priority ? [`> Priority: ${priority}`, `> Priority-copied: ${priority}`] : []),
    ...(defectRooted ? [`> Resolves: ${joinIds(resolves)}`] : []),
    `> Created: ${String(now).slice(0, 10)}`,
  ];
  const sections = PLAN_SECTIONS.map((section) => {
    const heading = defectRooted ? section.alias : section.title;
    const body = section.key === "concept" && concept != null ? String(concept).trim() : placeholder(section);
    // The behavior delta lives inside the third section — Specifications, or
    // Verification on a defect-rooted plan — so the `##`-level heading set is
    // untouched and both roots keep the sections they already have.
    // The Outcome delta stands directly above the Behavior delta, pre-filled
    // from the idea when `idea to-plan` hands in its outcome ids and desired outcomes.
    const delta = section.key === "specifications"
      ? `\n${INPUT_FORMS_STUB}\n\n${WORK_STUB}\n\n${renderOutcomeDelta(outcomes || {})}\n\n${BEHAVIOR_DELTA_STUB}\n`
      : "";
    return `## ${heading}\n\n${body}\n${delta}`;
  });
  return `Plan: ${titleCase(name)}\n${RULE}\n\n${meta.join("\n")}\n\n${sections.join("\n")}`;
}

/**
 * The line that opens a fenced block, in either of its spellings, split into
 * its indentation, its marker run, and its info string. Indentation is the
 * caller's to judge against its own column, because four spaces past that
 * column is a sample rather than a marker.
 */
// governs: B-8f1e1c37, B-eeb1f9f4, B-95c348cb, B-39e04aee
const FENCE_OPEN = /^( *)(`{3,}|~{3,})(.*)$/;

/** The line that closes one: a marker run and nothing else on the line. */
// governs: B-8f1e1c37, B-eeb1f9f4, B-95c348cb, B-39e04aee
const FENCE_CLOSE = /^( *)(`{3,}|~{3,})[ \t]*$/;

/**
 * The fence `line` opens — its character and its length — or null.
 *
 * A backtick fence's info string may not itself carry a backtick: that line is
 * a paragraph carrying inline code, not a fence, and reading it as one opened
 * a block that swallowed the rest of the bucket.
 */
// governs: B-8f1e1c37, B-eeb1f9f4, B-95c348cb, B-39e04aee
function opensFence(line, limit) {
  const match = FENCE_OPEN.exec(line);
  if (!match || match[1].length >= limit) return null;
  if (match[2][0] === "`" && match[3].includes("`")) return null;
  return { char: match[2][0], length: match[2].length };
}

/**
 * Whether `line` closes `fence`. A fence closes only on a run of the same
 * character, at least as long as the one that opened it, with nothing but
 * whitespace behind it — so ``` does not close ````, and ```js closes
 * nothing at all.
 *
 * Comparing only the marker's first character read both of those as closes.
 * The block then ended in the middle of its own sample, and the sample text
 * below the cut was read as a forecast: an Establish bucket holding nothing
 * but an example turned loose and forgave every capture.
 */
// governs: B-8f1e1c37, B-eeb1f9f4, B-95c348cb, B-39e04aee
function closesFence(line, fence, limit) {
  const match = FENCE_CLOSE.exec(line);
  return Boolean(match) && match[1].length < limit
    && match[2][0] === fence.char && match[2].length >= fence.length;
}

/**
 * The part of a line a reader of the rendered document can see, with any HTML
 * comment cut out of it. `state.open` carries an unterminated comment onto the
 * next line, which is what a browser does with one too. `touched` says the
 * line held markup nobody reading the plan can see.
 *
 * A code span outranks a comment when its backtick run opens first, the
 * precedence markdown itself gives them: inside `` `<!--` `` the marker is
 * literal text a reader does see, and reading it as markup swallowed the rest
 * of a document whose prose was *about* HTML comments — this repository's own
 * plan for this mechanism, among them. An unmatched run is literal backticks
 * and opens nothing.
 *
 * `shown(from, to)` is told each range of `raw` a reader sees, by offset,
 * for a caller that must edit the raw text where the reader read it.
 */
// governs: B-8f1e1c37, B-eeb1f9f4, B-95c348cb, B-39e04aee, B-55f606c0
function cutComments(raw, state, literal = () => false, shown = () => {}) {
  let visible = "";
  let rest = raw;
  let touched = false;
  const at = () => raw.length - rest.length;
  const keep = (length) => { shown(at(), at() + length); visible += rest.slice(0, length); };
  while (rest.length) {
    if (state.open) {
      touched = true;
      const closed = rest.indexOf("-->");
      if (closed === -1) return { visible, touched };
      state.open = false;
      rest = rest.slice(closed + 3);
      continue;
    }
    const opened = rest.indexOf("<!--");
    const tick = rest.indexOf("`");
    if (opened === -1 && tick === -1) { keep(rest.length); return { visible, touched }; }
    if (tick !== -1 && (opened === -1 || tick < opened)) {
      const run = /^`+/.exec(rest.slice(tick))[0];
      const closed = rest.indexOf(run, tick + run.length);
      const end = closed === -1 ? tick + run.length : closed + run.length;
      keep(end);
      rest = rest.slice(end);
      continue;
    }
    // An opener the caller says never closes where markdown would let it is
    // literal text a reader sees, not the start of a comment.
    if (literal(raw.length - rest.length + opened)) {
      keep(opened + 4);
      rest = rest.slice(opened + 4);
      continue;
    }
    keep(opened);
    state.open = true;
    touched = true;
    rest = rest.slice(opened + 4);
  }
  return { visible, touched };
}

/**
 * The one pass that decides what a reader of the rendered plan sees, line by
 * line, for every reader of a plan document: the heading scan every section
 * and subsection is found by, the Behavior delta segmenter, the
 * stranded-bucket check, the placeholder check, and the `### Work` and
 * `### Operating envelope` row readers. Each used to cut
 * fences, samples and comments with its own copy of these rules, and every
 * copy drifted — a comment spanning lines split a word in one, successive
 * comments dropped the text between them in another, a comment's trailing
 * `###` became a heading in a third. One scanner, stepped by its caller a line
 * at a time, now answers for all of them.
 *
 * `step(line, { limit, paragraph, listed })` says what the line is:
 *
 * - `fence` — part of a fenced block, its opening and closing markers
 *   included; nothing in it is markup, `<!--` least of all;
 * - `sample` — an indented code block, which starts only where the caller says
 *   no paragraph or list is open and runs while lines stay indented;
 * - `blank` — an empty line outside every comment;
 * - `hidden` — a line nobody sees: inside a comment, or holding nothing but
 *   comments. It is as though it were not there: it ends no paragraph, and
 *   the text either side of it reads as adjacent;
 * - `text` — `visible`, the text a reader sees. A comment spanning lines, or a
 *   run of them, is cut as one piece: the visible pieces before, between and
 *   after them are one run, reported on the line the last one closes (`at`).
 *   `block` is false when that run began inside a comment that opened its
 *   line, which is a block of its own, so its trailing text opens no heading
 *   and no fence.
 *
 * Handed the `lines` ahead, the scanner also tells a comment from a literal
 * `<!--`: an opener inside a line of text — anything before it on the line,
 * or the line indented as a continuation — is inline markup, which markdown
 * lets run only to the end of its paragraph, so one with no `-->` before the
 * next blank line is text a reader sees and opens nothing. An opener at the
 * head of a line is a block comment and runs until it closes.
 *
 * `finish()` names a fence or comment still open, by the line it opened on,
 * and hands back as one `text` step any run still waiting on a comment that
 * never closed — what a browser shows of it.
 */
// governs: B-8f1e1c37, B-eeb1f9f4, B-95c348cb, B-39e04aee, B-55f606c0, B-80aec9c3
export function visibleScanner({ commentOpen = false, lines = null } = {}) {
  const comment = { open: commentOpen };
  // An opener standing inside a line of text — anything before it on the
  // line, or the line indented as a continuation — is inline markup, and
  // markdown lets inline markup run only to the end of its paragraph: one
  // with no `-->` before the next blank line is literal text a reader sees.
  // An opener at the head of a line is a block and runs until it closes, or
  // to the end, which leaves it unterminated. Deciding this needs the lines
  // ahead, so a caller that hands them in gets it; without them every opener
  // opens a comment, as before.
  const literalAt = (raw, at, offset) => {
    if (!lines) return false;
    // An opener on a heading line opens a comment whatever follows: read as
    // literal, it would turn `### Work <!-- …` into a heading nobody's reader
    // recognises and drop the subsection under it silently, where a comment
    // left open makes it loudly unreadable.
    if (/^ {0,3}#{1,6}(?:\s|$)/.test(raw)) return false;
    const before = raw.slice(0, offset);
    if (!before.trim() && before.length < INDENTED_CODE) return false;
    if (raw.indexOf("-->", offset + 4) !== -1) return false;
    for (let next = at + 1; next < lines.length; next += 1) {
      const line = String(lines[next]);
      if (!line.trim()) return true;
      if (line.includes("-->")) return false;
    }
    return true;
  };
  let fence = null;
  let fenceAt = -1;
  let sample = false;
  let carry = null;
  let carryAt = -1;
  let carryBlock = true;
  let carryColumn = 0;
  let commentAt = -1;
  let index = -1;
  const step = (source, { limit = INDENTED_CODE, paragraph = false, listed = false } = {}) => {
    index += 1;
    const sourceRaw = String(source);
    const raw = sourceRaw.replace(/\t/g, "    ");
    if (fence) {
      if (closesFence(raw, fence, limit)) fence = null;
      return { kind: "fence", raw, at: index };
    }
    if (!raw.trim()) {
      return comment.open ? { kind: "hidden", raw, at: index, touched: true } : { kind: "blank", raw, at: index };
    }
    const column = raw.search(/\S/);
    if (!comment.open) {
      if (sample && column >= limit) return { kind: "sample", raw, at: index };
      sample = false;
      if (column >= limit && !paragraph && !listed) {
        sample = true;
        return { kind: "sample", raw, at: index };
      }
    }
    const wasOpen = comment.open;
    const at = index;
    const shown = [];
    const cut = cutComments(sourceRaw, comment, (offset) => literalAt(sourceRaw, at, offset),
      (from, to) => shown.push([Buffer.byteLength(sourceRaw.slice(0, from)), Buffer.byteLength(sourceRaw.slice(0, to))]));
    if (comment.open && (!wasOpen || raw.includes("-->"))) commentAt = index;
    if (carry === null) {
      carryAt = index;
      carryColumn = column;
      // A run that starts inside a comment — one opened on the line above
      // this scan began, or one opening this line — is that comment's block.
      carryBlock = !wasOpen && cut.visible.trim() !== "";
    }
    const joined = `${carry ?? ""}${cut.visible.replace(/\t/g, "    ")}`;
    if (comment.open) {
      carry = joined;
      return { kind: "hidden", raw, at: index, touched: true, shown };
    }
    const continued = carry !== null || wasOpen;
    const block = carry !== null ? carryBlock : !wasOpen;
    const origin = carryAt;
    carry = null;
    // A line holding nothing but comments is invisible, as though it were not
    // there: it ends no paragraph and stands in no bucket.
    if (!joined.trim()) {
      return { kind: "hidden", raw, at: index, origin, touched: cut.touched || continued, shown };
    }
    const opened = block ? opensFence(joined, limit) : null;
    if (opened) {
      fence = opened;
      fenceAt = origin;
      return { kind: "fence", raw, at: index, opens: true };
    }
    return { kind: "text", raw, visible: joined, at: index, origin, column: carryColumn, touched: cut.touched || continued, block, shown };
  };
  const finish = () => {
    const pending = carry === null ? null
      : { kind: "text", raw: carry, visible: carry, at: carryAt, origin: carryAt, column: carryColumn, touched: true, block: carryBlock };
    carry = null;
    return {
      fence: fence ? fenceAt : null,
      comment: comment.open ? commentAt : null,
      pending: pending && pending.visible.trim() ? pending : null,
    };
  };
  return { step, finish };
}

/**
 * Does the text a reader sees in `lines` open with the generator's
 * placeholder? Read through the one visible-text pass, with a paragraph kept
 * open across its lines so an indented continuation is text, and with the
 * visible runs joined on single spaces — so a comment before the placeholder,
 * a comment splitting one of its words, or a line wrap inside it all read as
 * the placeholder a reader sees. Shared by every subsection reader that asks
 * whether its subsection is still the stub.
 */
// governs: B-80aec9c3
export function opensWithPlaceholder(lines) {
  const scan = visibleScanner({ lines });
  let paragraph = false;
  const seen = [];
  const take = (step) => {
    if (step.kind === "text") {
      seen.push(step.visible);
      paragraph = true;
    } else if (step.kind === "blank" || step.kind === "sample" || (step.kind === "fence" && step.opens)) {
      paragraph = false;
    }
  };
  for (const line of lines) take(scan.step(line, { paragraph }));
  const { pending } = scan.finish();
  if (pending) take(pending);
  return seen.join(" ").replace(/\s+/g, " ").trim().startsWith(PLACEHOLDER_PREFIX);
}

/**
 * Every heading in the document, with its level, in document order — and what
 * the scan could not settle.
 *
 * Both of markdown's spellings count: `## Section`, and a paragraph underlined
 * with equals signs or dashes. Reading only the first left a heading a reader
 * plainly sees invisible to the section split and the subsection split alike,
 * and a subsection whose heading nobody finds reads exactly like a subsection
 * nobody wrote — the mechanism disengaging with nothing recorded.
 *
 * A heading inside a fenced code block is sample text, not a heading — plans
 * carry diagrams and snippets, and one of those must not move a boundary.
 * `parsePlan` takes the `##` level for its sections; `parseBehaviorDelta`
 * takes the `###` level for the subsection inside one. One scanner, so a
 * fence that hides a `##` from the section split hides a `###` from the
 * subsection split too.
 *
 * The same reasoning reaches past fences, because this function decides where
 * a section and a subsection end and every reader downstream sees only what it
 * cut:
 *
 * - A heading **inside an HTML comment** is invisible in the rendered
 *   document, so it is not a heading. It was ending the subsection at a line
 *   no reader of the plan sees, and every bucket below the cut vanished —
 *   which is `forecast_unmet` silently never firing, the quiet direction.
 * - A heading **indented four spaces or more** is a code block's content, not
 *   a heading, exactly as markdown reads it. This is the indented spelling of
 *   the sample a fence spells the other way, and the two cannot give opposite
 *   answers.
 * - An **indented code block** is scanned for neither headings nor comments,
 *   so a `<!--` shown inside a sample opens nothing. A comment scanner that
 *   ran over sample text swallowed the rest of the document from a line that
 *   was only ever an example.
 *
 * The scan follows list marker content columns, including nested lists and
 * continuations after blank lines. An indented heading in an item is content;
 * one outside an item may open a section. `unreadable` names block structure
 * the scan still cannot settle, including an open fence or comment.
 */
/**
 * An ATX heading and its text, wherever a heading is read — the section split,
 * the subsection split, and the bucket segmenter that has to know a heading
 * ended the bucket above it. One pattern, so the three cannot disagree about
 * what a heading is.
 */
// governs: B-8f1e1c37, B-eeb1f9f4, B-95c348cb, B-39e04aee
const ATX_HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/;

/**
 * A heading's text, with the closing `#` sequence CommonMark allows cut off.
 * `### Behavior delta ###` and `### Behavior delta` are one heading spelled
 * two ways, and a reader of the rendered document sees the same words in
 * both; comparing the raw text made the second spelling a heading nobody
 * matched, which disengaged the mechanism that reads it — silently, because a
 * subsection nobody found reads exactly like a subsection nobody wrote. The
 * sequence counts only when spaces stand in front of it, which is markdown's
 * own rule: `### C#` is a heading about C#.
 */
// governs: B-8f1e1c37, B-eeb1f9f4, B-95c348cb, B-39e04aee
function headingTitle(text) {
  return String(text).replace(/[ \t]+#+[ \t]*$/, "").trim();
}

/**
 * Markdown's other spelling of a heading: a paragraph with a run of equals
 * signs (level 1) or dashes (level 2) under it. A reader of the rendered
 * document sees a heading, so this scan has to see one too — matching `#`
 * alone made a whole spelling of a heading invisible, and a subsection whose
 * heading nobody found reads exactly like a subsection nobody wrote, which
 * disengages the mechanism with no record at all.
 *
 * The underline is only an underline when a paragraph is open above it, which
 * is markdown's own rule and the one that tells it apart from a thematic
 * break: a run of dashes after a blank line is a rule, and a run of dashes
 * under a sentence is a heading. A list item is not a paragraph for this
 * purpose — `- item` over `---` closes the list and leaves a thematic break —
 * so `setext` is dropped the moment a bullet is seen.
 *
 * **Only a plain paragraph can be underlined**, and everything else says so
 * rather than guessing. A line opening a block that is not a paragraph — a
 * blockquote, a table row, a continuation lazily hanging off a list item, a
 * line indented into a sample — is not a paragraph a run of dashes turns into
 * a heading; CommonMark reads the dashes under each of those as a thematic
 * break instead. Accumulating them invented headings the rendered document
 * does not show, and an invented heading truncates the Behavior delta
 * subsection with every Amend and Replace bucket below the cut — which is
 * `forecast_unmet` silently never firing, a false pass nobody sees.
 *
 * Telling those apart exactly is a markdown implementation, so this scan does
 * the cheap thing instead: a run of dashes or equals signs standing under a
 * line it will not underline is neither a heading nor nothing, it is
 * `unreadable`. The reader of this scan turns that into an unsure parse, which
 * costs one `--deviation` line and puts its reason on the close event. A
 * bullet is the one shape excluded, because CommonMark is explicit there — a
 * run of dashes under a list item closes the list and is a break, which is the
 * answer this scan already gives.
 *
 * A heading spelled this way spans two lines, which is why a heading record
 * carries `after` beside `index`: the section under it starts after its
 * underline, and the section above it ends at its first line. For an ATX
 * heading the two are the same line.
 */
// governs: B-8f1e1c37, B-eeb1f9f4, B-95c348cb, B-39e04aee
const SETEXT_UNDERLINE = /^ {0,3}(=+|-+)[ \t]*$/;

/**
 * A line that opens something other than a paragraph, so no underline under it
 * is a heading: a blockquote, a table row, a raw HTML block, which runs to the
 * next blank line and swallows a run of dashes rather than being underlined by
 * one, and a line opening with a bracket — a link reference definition or a
 * footnote definition, neither of which is paragraph text a run of dashes
 * turns into a heading. The table test is a bare pipe on purpose, and the
 * bracket test is a bare bracket for the same reason: recognising a GFM table
 * or a link reference definition properly means reading its delimiter row or
 * its destination, and either of those under a run of dashes is exactly the
 * case this scan wants to answer "unsure" to rather than to answer cleverly.
 * A paragraph that happens to open with a link pays one `--deviation` line for
 * that breadth, and only when a run of dashes follows it.
 */
// governs: B-8f1e1c37, B-eeb1f9f4, B-95c348cb, B-39e04aee
const NOT_A_PARAGRAPH = /^ {0,3}>|\||^ {0,3}<[A-Za-z!/?]|^ {0,3}\[/;

/**
 * A line a reader sees as markers with no word in it — `***`, `___`, `---`,
 * `===`, `<!-- -->` once its comment is cut, and a bare list marker `1.` or
 * `1)`. Markdown has several blocks spelled that way and this scan reads none
 * of them, so rather than enumerate the ones it knows (a thematic break is
 * only the commonest), it refuses to open a paragraph on any line carrying no
 * letter at all. A letter in any script counts, so a plan written in one that
 * has no ASCII letters is prose here like any other.
 *
 * Without this, two adjacent runs of punctuation invented a heading the
 * rendered document does not show: `***` opened a paragraph and the `---`
 * under it underlined that paragraph into a level-2 heading, truncating the
 * Behavior delta subsection with every bucket below the cut — `forecast_unmet`
 * silently never firing, which is the false pass nobody sees. `---` over `---`
 * did it with one character, and `[ref]: /url` over `---` did it with a link
 * reference definition.
 *
 * **A digit is not a word here**, which is what the rule reaches that spelling
 * out markdown's list grammar does not. `BULLET_LINE` wants whitespace behind
 * the marker, so a line that is only `1.` or `1)` or `  1.` is no bullet — and
 * while its digit was a word, it was prose this scan opened a paragraph on and
 * the `---` under it became a level-2 heading, with the Amend bucket below the
 * cut vanishing exactly as `***` made it vanish. Reading `1.` as an empty list
 * item instead would be one more markdown rule to get right; refusing to open
 * a paragraph on a line with no letter in it is the same doubt already written
 * here, stated once. A line of digits alone — `2026` under a run of dashes —
 * is a heading a reader may well see, and it costs the one `--deviation` line
 * every shape this scan will not place costs.
 */
// governs: B-8f1e1c37, B-eeb1f9f4, B-95c348cb, B-39e04aee
const NO_WORD_IN_IT = /^[^\p{L}]*$/u;

// governs: B-8f1e1c37, B-eeb1f9f4, B-95c348cb, B-39e04aee, B-55f606c0, B-de320a62
export function scanDocument(lines) {
  const headings = [];
  const visibleText = [];
  const unreadable = [];
  const itemLines = new Set();
  const limit = INDENTED_CODE;
  const scan = visibleScanner({ lines });
  let paragraph = false;
  const itemColumns = [];
  let itemParagraph = false;
  let itemContinuation = false;
  let blankBefore = false;
  // Retained in the scan result for readers that report unplaceable boundaries.
  const unplacedHeadings = [];
  // What a reader sees on each unplaced line, so a reader can ask whether
  // that line, were it a heading, would be one of its own subsection headings.
  const unplacedVisible = new Map();
  // Where each run of dashes or equals signs this scan cannot place stands.
  // Doubt is positional: a reader keeps only the doubt that stands where it
  // could move one of that reader's own boundaries.
  const unplacedUnderlines = [];
  // The open paragraph a setext underline would turn into a heading: where it
  // started and the words it holds. Null whenever no such paragraph is open —
  // after a blank line, a bullet, a heading, a fence, or a sample.
  let setext = null;
  // The last visible line was one this scan will not underline, but a reader
  // of the rendered document might: a blockquote, a table row, a lazy list
  // continuation, an indented continuation. An underline landing here is the
  // shape this scan says it cannot place.
  let ambiguous = false;
  // Acceptance-criteria setext headings cannot silently end the third section.
  let inSpecifications = false;
  let inAcceptanceCriteria = false;
  const reset = () => {
    paragraph = false;
    setext = null;
    ambiguous = false;
  };
  const read = (step) => {
    // Blank, a fence opening or a sample each end the paragraph above them.
    // A line inside a fence, a sample or a comment changes nothing, and a
    // line holding only a comment is as though it were not there.
    if (step.kind === "blank" || (step.kind === "fence" && step.opens) || step.kind === "sample") {
      reset();
      if (step.kind === "blank") {
        blankBefore = true;
        itemParagraph = false;
        itemContinuation = false;
      }
      return;
    }
    if (step.kind !== "text") return;
    visibleText.push(step.visible);
    // What trails a comment that opened a line belongs to that comment's
    // block: it starts no heading, fence or underline of its own.
    if (!step.block) return;
    const index = step.at;
    const visible = step.visible;
    const column = step.column;
    const underline = SETEXT_UNDERLINE.exec(visible);
    const bulletMatch = BULLET_LINE.exec(visible);
    const wasInItem = itemColumns.length > 0;
    // Resolve the innermost container first. A non-marker, non-heading line
    // can continue its paragraph lazily regardless of whether it contains
    // letters. After
    // a blank, only indentation can keep a container open. A marker at the
    // parent's content column starts a child; one at a marker column starts
    // a sibling. Returning from a child leaves the parent open.
    const atx = ATX_HEADING.exec(visible);
    const lazyItem = wasInItem && itemParagraph && !blankBefore && !bulletMatch && !atx
      && (!underline || itemContinuation);
    if (!lazyItem) {
      while (itemColumns.length && column < itemColumns.at(-1).content) itemColumns.pop();
      if (bulletMatch) {
        while (itemColumns.length && column <= itemColumns.at(-1).marker) itemColumns.pop();
        itemColumns.push({ marker: column, content: bulletMatch[0].length - bulletMatch[2].length });
      }
    }
    const inItem = lazyItem || itemColumns.length > 0;
    // A heading short of an open item's content column, without a separating
    // blank line, is neither a lazy paragraph line nor a heading at the margin.
    if (atx && wasInItem && !inItem && column > 0 && !blankBefore) {
      unplacedHeadings.push(index);
      unplacedVisible.set(index, visible);
      itemParagraph = false;
      itemContinuation = false;
      blankBefore = false;
      reset();
      return;
    }
    if (inItem) itemLines.add(index);
    const continuedItem = itemParagraph;
    itemParagraph = inItem && !underline;
    itemContinuation = inItem && !bulletMatch && !underline;
    blankBefore = false;
    if (underline && inItem) {
      setext = null;
      ambiguous = false;
      paragraph = true;
      return;
    }
    if (underline && continuedItem) {
      itemParagraph = false;
      setext = null;
      ambiguous = false;
      paragraph = false;
      return;
    }
    if (underline && setext) {
      if (inSpecifications && (inAcceptanceCriteria || bucketLabel(setext.text))) {
        // The pair is a heading, but letting it end this section would hide
        // the remaining slice groups and Work rows from every plan reader.
        unplacedHeadings.push(index);
        // It still ends the current subsection. Keep that boundary visible
        // to subsection readers without treating it as a section heading.
        headings.push({ index: setext.index, after: index, level: 3, title: setext.text });
        paragraph = false;
        setext = null;
        ambiguous = false;
        return;
      }
      headings.push({
        index: setext.index,
        after: index,
        level: underline[1].startsWith("=") ? 1 : 2,
        title: setext.text,
      });
      if (underline[1].startsWith("-")) {
        inSpecifications = [PLAN_SECTIONS[2].title, PLAN_SECTIONS[2].alias]
          .some((title) => isDeltaHeading(setext.text, title));
      }
      inAcceptanceCriteria = false;
      paragraph = false;
      setext = null;
      ambiguous = false;
      return;
    }
    // A run of dashes or equals signs over which this scan refused to open a
    // paragraph is neither a heading nor plainly a break, and both answers
    // move a boundary every reader downstream sees only the far side of. Say
    // so instead of picking one.
    if (underline && ambiguous) {
      unplacedUnderlines.push(index);
      paragraph = false;
      ambiguous = false;
      return;
    }
    // An indented ATX line belongs to an item only at or beyond its content
    // column. Once the line returns to the margin, it can open a section.
    const heading = inItem ? null : atx;
    if (heading) {
      const title = headingTitle(heading[2] ?? "");
      headings.push({ index, after: index, level: heading[1].length, title });
      if (heading[1].length === 2) {
        inSpecifications = [PLAN_SECTIONS[2].title, PLAN_SECTIONS[2].alias]
          .some((section) => isDeltaHeading(title, section));
        inAcceptanceCriteria = false;
      } else if (heading[1].length === 3 && inSpecifications) {
        inAcceptanceCriteria = isDeltaHeading(title, "Acceptance criteria");
      }
      paragraph = false;
      setext = null;
      ambiguous = false;
      return;
    }
    // Only a plain paragraph line joins the run an underline can heading-ise.
    // A bullet's own text is not one, and neither is an indented continuation,
    // a blockquote, or a table row — see `NOT_A_PARAGRAPH`. A bullet is
    // settled (`- item` over `---` is a break, which is what this gives); the
    // rest leave the next underline unplaceable rather than guessed at.
    //
    // The doubt lasts until the run does. A plain line under a blockquote is a
    // lazy continuation of the quote, not a paragraph of its own, so letting it
    // open a fresh run put the invented heading back one line lower — `> an
    // aside` over `a continuation of it` over `---` read as a confident level-2
    // heading, and the Amend bucket below the cut vanished. Only a blank line,
    // a bullet, a heading, a fence or a sample ends a run here.
    const bullet = Boolean(bulletMatch);
    if (bullet) {
      setext = null;
      ambiguous = false;
    } else if (column >= limit || inItem || NOT_A_PARAGRAPH.test(visible) || NO_WORD_IN_IT.test(visible)) {
      setext = null;
      ambiguous = true;
    } else if (ambiguous) {
      setext = null;
    } else {
      if (setext) setext.text = `${setext.text} ${visible.trim()}`;
      else setext = { index, text: visible.trim() };
    }
    paragraph = true;
  };
  for (const source of lines) read(scan.step(source, { limit, paragraph, listed: itemColumns.length > 0 }));
  const open = scan.finish();
  if (open.pending) read(open.pending);
  if (open.fence !== null) unreadable.push("unterminated fence");
  if (open.comment !== null) unreadable.push("unterminated HTML comment");
  return { headings, visible: visibleText, unreadable, unplacedHeadings, unplacedVisible, unplacedUnderlines, itemLines };
}

/**
 * The index of the first level-2 heading after line `after`, or the line
 * count: read through the same visible-text scan as every section boundary,
 * so a setext level-2 heading ends the header, and a `## ` inside an HTML
 * comment, a fenced block or an indented sample never does.
 */
// governs: B-5e7c89e4, B-cb5aaf7e, B-6c2e91c1
function firstSectionIndex(lines, after = -1) {
  const first = documentHeadings(lines).find((entry) => entry.level === 2 && entry.index > after);
  return first ? first.index : lines.length;
}

/**
 * The header callout block as a reader sees it: `end`, where the block stops
 * (`firstSectionIndex`), and `visible[i]`, the text a reader sees on line i,
 * or null for a line inside an HTML comment or a fenced block, or one a
 * comment run spans. Every reader and writer of a header callout -- `> Key:`
 * metadata and `> Slice` lines alike -- reads through it, so an example in a
 * comment or a fence is never taken for a record, nor rewritten as one.
 * Blank-separated indentation opens a sample. An indented continuation of
 * visible prose stays visible, including malformed ledger lines that the
 * slice reader must report as problems.
 */
// governs: B-5e7c89e4, B-cb5aaf7e
function headerVisibility(lines) {
  const end = firstSectionIndex(lines);
  const scan = visibleScanner({ lines });
  const visible = new Array(end).fill(null);
  const ends = new Array(end).fill(null);
  const shown = new Array(end).fill(null);
  const kinds = new Array(end).fill(null);
  let paragraph = false;
  for (let index = 0; index < end; index += 1) {
    const step = scan.step(String(lines[index]).replace(/\r$/, ""), { paragraph });
    if (step.kind === "text") paragraph = true;
    else if (step.kind === "blank" || step.kind === "sample" || step.kind === "fence") paragraph = false;
    kinds[index] = step.kind;
    shown[index] = step.shown ?? [];
    if (step.kind === "text" && step.block) {
      visible[step.origin] = step.visible;
      ends[step.origin] = index;
    }
  }
  return { end, visible, ends, shown, kinds };
}

/** The reader's callouts, with the source and visible byte ranges used by writers. */
// governs: B-5e7c89e4, B-cb5aaf7e, B-03eb1908
function headerCallouts(lines) {
  const header = headerVisibility(lines);
  const spans = [];
  for (let start = 0; start < header.end; start += 1) {
    const visible = header.visible[start];
    if (visible === null) continue;
    const match = /^[ \t]*>\s*([A-Za-z][A-Za-z0-9 -]*):\s*(.*)$/.exec(visible);
    if (!match) continue;
    const end = header.ends[start] ?? start;
    const shown = [];
    const comments = [];
    for (let at = start; at <= end; at += 1) {
      const ranges = header.shown[at] ?? [];
      shown.push({ line: at, ranges });
      const length = Buffer.byteLength(String(lines[at]).replace(/\r$/, ""));
      let cursor = 0;
      for (const [from, to] of ranges) {
        if (from > cursor) comments.push({ line: at, from: cursor, to: from });
        cursor = to;
      }
      if (cursor < length) comments.push({ line: at, from: cursor, to: length });
    }
    spans.push({ key: match[1].trim().toLowerCase(), value: match[2].trim(), start, end, shown, comments });
  }
  return spans;
}

// governs: B-cb5aaf7e, B-5e7c89e4, B-03eb1908
function duplicateCalloutProblems(spans) {
  const first = new Map();
  const problems = [];
  for (const span of spans) {
    if (first.has(span.key)) {
      const earlier = first.get(span.key);
      problems.push({ line: span.start + 1, text: `> ${span.key}:`, key: span.key,
        lines: [earlier.start + 1, span.start + 1],
        expected: `one ${span.key} callout; lines ${earlier.start + 1} and ${span.start + 1} both name it` });
    } else first.set(span.key, span);
  }
  return problems;
}

// governs: B-cb5aaf7e, B-5e7c89e4, B-03eb1908
function refuseDuplicateCallouts(spans) {
  const problems = duplicateCalloutProblems(spans);
  if (problems.length) fail("plan_callout_duplicate", problems.map((problem) =>
    `${problem.key} appears on lines ${problem.lines.join(" and ")}`).join("; "), { problems });
}

/** Just the headings, for the readers that have no boundary to be unsure about. */
// governs: B-8f1e1c37, B-eeb1f9f4, B-95c348cb, B-39e04aee
function documentHeadings(lines) {
  return scanDocument(lines).headings;
}

/**
 * Read a plan back: its title, its callout lines, and whether each section has
 * been written. "Drafted" means the section holds something other than the
 * placeholder the generator put there.
 */
// governs: B-cb5aaf7e, B-6c2e91c1, B-a5fb4bc7, B-c27a79f0, B-03eb1908
export function parsePlan(text) {
  const lines = String(text).split(/\r?\n/);
  const titleLine = lines.findIndex((line) => line.startsWith("Plan: "));
  if (titleLine === -1 || !/^=+$/.test(lines[titleLine + 1] || "")) {
    fail("not_a_plan", "a plan document opens with `Plan: <name>` underlined by `=`");
  }
  const meta = {};
  const callouts = headerCallouts(lines);
  const calloutProblems = duplicateCalloutProblems(callouts);
  for (const span of callouts) if (!(span.key in meta)) meta[span.key] = span.value;
  const headings = documentHeadings(lines).filter((entry) => entry.level === 2);
  /**
   * Which heading set this document uses is read off the root callout, the
   * same one already harvested above — `> Resolves:` means Diagnosis / Fix /
   * Verification, `> Idea:` or neither means Concept / Workflows /
   * Specifications. A heading from the other set is then not a section
   * heading at all, so the section it would have started reads undrafted and
   * the existing drafted-check refuses it — no new refusal here, and no
   * ambiguity for a document that happens to carry both roots (parsePlan
   * itself never refuses that; the commands that consume a root do).
   */
  const resolves = splitIds(meta.resolves);
  const defectRooted = resolves.length > 0;
  const sections = {};
  for (const section of PLAN_SECTIONS) {
    const heading = defectRooted ? section.alias : section.title;
    const position = headings.findIndex((entry) => entry.title === heading);
    if (position === -1) {
      sections[section.key] = { present: false, drafted: false, body: "" };
      continue;
    }
    const start = headings[position].after + 1;
    const end = headings[position + 1] ? headings[position + 1].index : lines.length;
    const body = lines.slice(start, end).join("\n").trim();
    sections[section.key] = {
      present: true,
      drafted: body.length > 0 && !body.startsWith(PLACEHOLDER_PREFIX),
      body,
    };
  }
  const goals = splitIds(meta.goals) || (meta.goal ? [meta.goal] : []);
  return {
    title: lines[titleLine].slice("Plan: ".length).trim(),
    status: meta.status || null,
    idea: meta.idea || null,
    goal: meta.goal || null,
    goals,
    disposition: meta.disposition || null,
    prototype: meta.prototype || null,
    preserves: splitIds(meta.preserves),
    retires: splitIds(meta.retires),
    priority: meta.priority || null,
    priorityCopied: meta["priority-copied"] || meta["priority copied"] || null,
    created: meta.created || null,
    approvedBy: meta["approved-by"] || null,
    approved: meta.approved || null,
    resolves,
    ...(calloutProblems.length ? { calloutProblems } : {}),
    sections,
  };
}

/**
 * The heading of the subsection a plan states its forecast behavior delta
 * under.
 *
 * It lives at `###`, one level below the section headings, so it sits *inside*
 * the specifications body rather than starting a section of its own.
 * `parsePlan` matches section boundaries at `## ` exactly, and both heading
 * sets — Specifications and Verification — get the subsection without either
 * set changing.
 */
// governs: B-8f1e1c37, B-95c348cb, B-eeb1f9f4, B-841accc7
export const BEHAVIOR_DELTA_HEADING = "Behavior delta";

/**
 * The subsection every plan carries, with its four buckets already written in
 * the house form.
 *
 * This is the other half of closing the recognition, and the half that makes
 * it fair rather than merely strict. The reader accepts one spelling of a
 * bucket lead; an author who never learns which one is never asked to, because
 * the controller has already written all four of them into the document. What
 * is left to write is the forecast under each — which is the work — and the
 * lead lines stay as they were emitted.
 *
 * The placeholder line comes first and it opens with `PLACEHOLDER_PREFIX`, so
 * the subsection reads unauthored until a person replaces it: `planForecast`
 * returns null for that, nothing is measured, and nothing is refused. A stub
 * the controller wrote is not a forecast the controller made.
 *
 * **Every bucket opens with a claim of emptiness**, and that is the half a
 * half-authored document turns on. Once the placeholder paragraph is gone the
 * subsection is authored and the four buckets are read as they stand, so what
 * the controller left in them is what the plan forecasts. `_None yet._` makes
 * that forecast zero — `forecastsNothing` reads it, so the bucket has no
 * entries — and zero is the loud direction in every one of the four: a capture
 * is `unforecast_established`, an amendment `unforecast_amended`, a retirement
 * `unforecast_retired`, and the close names all of them until a `--deviation`
 * line answers. The guidance behind the marker is the reason the bucket is
 * empty, which is where `forecastsNothing` already says a reason belongs.
 *
 * The alternative — leaving the guidance as the bucket's own forecast — reads
 * as prose naming no behavior id, which turns Establish **loose** and forgives
 * every capture there will ever be, silently. That is the one direction
 * nothing else catches, and it is not a direction to leave a template pointing
 * in.
 *
 * A marker left behind on a bucket the author did fill costs nothing on the
 * three buckets measured by ids: `harvestIds` reads every line of a bucket
 * whatever its entries said, so the ids on the bullets under a Keep, Replace
 * or Amend lead are forecast exactly as they would be without it.
 *
 * Establish is measured by ENTRIES, not ids, so there it does cost something:
 * a lead still reading `_None yet._` above the author's own prose bullets
 * forecasts zero entries, and every capture is then unforecast until
 * `--deviation` answers. That is the loud direction and no promise is lost —
 * the author is told, in the refusal, against a forecast of nothing they did
 * not mean to make. Filling a bucket means replacing its marker, and on
 * Establish that is not optional.
 */
// governs: B-8a1bde7b, B-8f1e1c37
export const BEHAVIOR_DELTA_STUB = [
  `### ${BEHAVIOR_DELTA_HEADING}`,
  "",
  `${PLACEHOLDER_PREFIX} — run \`gdd behaviors --applies-to <path>\` over the paths this stream`,
  "will touch and partition the result into the four buckets below. Replace this paragraph and",
  "every `_None yet._`, and leave each bucket's first line as it stands: `**Keep** — …` at the",
  "head of a line is the one spelling the reader accepts, and every other one is refused._",
  "",
  "**Keep** — _None yet._ Still true when this work lands; bind the at-risk subset with `--preserves`.",
  "",
  "**Replace** — _None yet._ This work makes them false; bind with `--retires`.",
  "",
  "**Amend** — _None yet._ Still about the same subject, no longer accurate as written.",
  "",
  "**Establish** — _None yet._ New facts, captured after the code lands.",
].join("\n");

/** The heading of the subsection naming the outcomes a plan delivers, changes or proposes. */
// governs: B-f6c1eb0b
export const OUTCOME_DELTA_HEADING = "Outcome delta";

/** Its three buckets: existing outcomes delivered as they read, existing ones reworded, new ones. */
// governs: B-f6c1eb0b
export const OUTCOME_DELTA_BUCKETS = ["deliver", "change", "propose"];

/**
 * The Outcome delta as `plan new` writes it, directly above the Behavior
 * delta: the outcomes are decided first and drive which behaviors the work
 * establishes or touches (plan Decision 1). Same house form as the Behavior
 * delta -- a placeholder paragraph that reads `stub` until replaced, and each
 * bucket opening with `_None yet._` so a half-filled subsection forecasts
 * zero rather than prose. `deliver` and `propose` pre-fill two buckets for
 * `idea to-plan`: the idea's linked outcome ids, and its desired outcome
 * statements as Propose items not yet proposed.
 */
// governs: B-f6c1eb0b
export function renderOutcomeDelta({ deliver = [], propose = [] } = {}) {
  const bucket = (lead, items, guidance) => (items.length
    ? [`${lead}`, "", ...items.map((item) => `- ${item}`)]
    : [`${lead} — _None yet._ ${guidance}`]);
  return [
    `### ${OUTCOME_DELTA_HEADING}`,
    "",
    `${PLACEHOLDER_PREFIX} — name the outcomes this work delivers or changes, and propose the new`,
    "ones it needs; write this subsection before the Behavior delta below, which follows from it.",
    "Replace this paragraph and every `_None yet._`, and leave each bucket's first line as it",
    "stands: `**Deliver** — …` at the head of a line is the one spelling the reader accepts._",
    "",
    ...bucket("**Deliver**", deliver.map((id) => `\`${id}\``), "Existing outcomes this work delivers without changing what they say."),
    "",
    ...bucket("**Change**", [], "Existing outcomes whose statement this work changes; give the new statement."),
    "",
    ...bucket("**Propose**", propose, "New outcomes this work creates; `outcome propose` each and write its id here before conversion."),
  ].join("\n");
}

/** The untouched subsection. */
// governs: B-f6c1eb0b
export const OUTCOME_DELTA_STUB = renderOutcomeDelta();

/**
 * Is this heading the one the delta subsection is written under?
 *
 * The comparison is on the words a reader of the rendered document sees, not
 * on the characters that style them: emphasis around the title, a trailing
 * colon or full stop, and (cut one level up, in `headingTitle`) an ATX closing
 * sequence all leave the same heading on the page. Every one of those
 * spellings used to read as *no subsection at all*, which is the invisible
 * direction — a plan whose forecast was typed by hand under a heading nobody
 * writes for it disengaged the whole mechanism and forgave every capture.
 * Nothing in the controller writes this heading, so hand-typed drift is the
 * normal case and not the exotic one.
 */
// governs: B-8f1e1c37, B-95c348cb, B-eeb1f9f4
function isBehaviorDeltaHeading(title) {
  return isDeltaHeading(title, BEHAVIOR_DELTA_HEADING);
}

/** The same test against any delta subsection's heading. */
// governs: B-8f1e1c37, B-95c348cb, B-eeb1f9f4
function isDeltaHeading(title, heading) {
  // A heading wrapped in a link or in HTML emphasis renders the same words a
  // reader sees, so the wrapper comes off before the words are compared.
  const bare = unlink(unhtml(String(title))).replace(/[*_`~]/g, "").replace(/[\s:.]+$/, "").trim();
  return bare.toLowerCase() === String(heading).toLowerCase();
}

/** The whole subsection as `plan new` writes it, heading included. */
// governs: B-8a1bde7b
export function renderBehaviorDelta() {
  return `${BEHAVIOR_DELTA_STUB}\n`;
}

/**
 * The body of the `### Behavior delta` subsection inside a specifications
 * body, or `null` when the document has no such subsection. Fence-aware and
 * spelling-tolerant for the same reasons `parseBehaviorDelta` is: a plan that
 * quotes the stub in a code block — this process's own stream plan does — is
 * showing an example, not carrying the section, and a heading dressed in
 * emphasis is still the heading a reader sees.
 */
// governs: none
export function behaviorDeltaBody(specificationsBody) {
  const lines = String(specificationsBody).split(/\r?\n/);
  const headings = scanDocument(lines).headings;
  const position = headings.findIndex((entry) => entry.level === 3
    && isBehaviorDeltaHeading(entry.title));
  if (position === -1) return null;
  // The subsection ends where the next heading at its level or above begins,
  // the same boundary `parseBehaviorDelta` cuts on: a `####` under it is part
  // of it, a sibling `###` or a new `##` is not.
  const next = headings.slice(position + 1).find((entry) => entry.level <= 3);
  return lines.slice(headings[position].index + 1, next ? next.index : lines.length).join("\n").trim();
}

/**
 * Whether the delta has been written yet, said and never refused. `stub`
 * covers both the untouched subsection and a document predating the template
 * that has no subsection at all — neither has been written, and the difference
 * is not one a reader can act on differently. The judgement is
 * `parseBehaviorDelta`'s own `authored`, so the one reader that decides
 * whether a forecast exists is the one that reports it here.
 */
// governs: B-4d82bf85
export function behaviorDeltaState(specificationsBody) {
  return parseBehaviorDelta(specificationsBody).authored ? "authored" : "stub";
}

/**
 * Whether a plan's behavior delta still forecasts nothing anyone wrote: no
 * `### Behavior delta` subsection, its placeholder paragraph still opening it,
 * or every line under it a bucket lead still reading `_None yet._`. An explicit
 * `_None._`, an entry or any prose of the author's own is written.
 */
// governs: B-4798f978
export function behaviorDeltaUnwritten(text) {
  const delta = parseBehaviorDelta(text);
  if (!delta.present || !delta.authored) return true;
  const stubLead = /^\*\*(Keep|Replace|Amend|Establish)\*\* — _None yet\._/;
  return String(behaviorDeltaBody(text) ?? "").split(/\r?\n/)
    .every((line) => !line.trim() || stubLead.test(line.trim()));
}

/** The heading of the subsection that lists a plan's work in the house form. */
// governs: B-80aec9c3
export const WORK_HEADING = "Work";

/** The capability words a work row may name, the directory names under capabilities/. */
// governs: B-80aec9c3
export const WORK_CAPABILITIES = ["architecture", "clarify", "deliver", "design", "document", "implement", "operate", "plan", "verify"];

/**
 * The `### Work` subsection every plan carries, above the behavior delta in
 * Specifications (Verification on a defect-rooted plan). Its placeholder
 * opens with `PLACEHOLDER_PREFIX`, so the list reads `stub` until a person
 * replaces it, and a stub mints nothing: conversion then behaves as it did
 * before the subsection existed and `gdd next` advises `decompose_work`.
 */
// governs: B-80aec9c3
export const WORK_STUB = [
  `### ${WORK_HEADING}`,
  "",
  `${PLACEHOLDER_PREFIX} — list the bounded pieces of work this stream needs, one per line in the`,
  "house form below; `plan to-goal` and `plan emit` mint each row as a work item on the goal they",
  "create. A bold title, an em-dash, a capability word (architecture, clarify, deliver, design,",
  "document, implement, operate, plan or verify), then optionally an em-dash and the paths the",
  "work touches, comma-separated, and on a stream plan an em-dash and `slice N`. Replace this",
  "paragraph and the example row._",
  "",
  "- **Describe the first piece of work** — implement — `src/**`",
].join("\n");

/** Is this heading the work subsection's, in any of the spellings a reader sees as the same? */
// governs: B-80aec9c3
function isWorkHeading(title) {
  const bare = String(title).replace(/[*_`~]/g, "").replace(/[\s:.]+$/, "").trim();
  return bare.toLowerCase() === WORK_HEADING.toLowerCase();
}

/** A row's segments, split on an em-dash or a double hyphen standing between spaces. */
// governs: B-80aec9c3
const WORK_ROW = /^(\s*)- \*\*(.+?)\*\*\s+(?:—|--)\s+(.+)$/;

/**
 * Whether a 0-based line index stands inside the plan's third section --
 * `## Specifications`, or `## Verification` on a defect-rooted plan -- strictly
 * between its heading and the next `##`. Every section carrying that title
 * counts, and a text holding no `##` heading at all is taken to be that
 * section already, so every index is inside it. One rule, shared by every
 * reader that asks where the third section's doubt stands.
 */
// governs: B-80aec9c3, B-72cb174a, B-de320a62
function thirdSectionContains(headings, lines) {
  const sectionTitles = [PLAN_SECTIONS[2].title, PLAN_SECTIONS[2].alias].map((title) => title.toLowerCase());
  const level2 = headings.filter((entry) => entry.level === 2);
  // Every section carrying the third section's title counts: a document
  // with two `## Specifications` headings and a `### Work` under each holds
  // two lists, which is the same question two subsections under one
  // section ask, and is refused the same way.
  const sections = level2.filter((entry) => sectionTitles.includes(String(entry.title).replace(/[*_`~]/g, "").replace(/[\s:.]+$/, "").trim().toLowerCase()))
    .map((entry) => ({ start: entry.index, end: level2[level2.indexOf(entry) + 1]?.index ?? lines.length }));
  return (index) => (level2.length === 0) || sections.some((range) => index > range.start && index < range.end);
}

/**
 * The first `### <title>` subsection standing under the plan's third section
 * (`## Specifications`, or `## Verification` on a defect-rooted plan) and
 * before the next `##`, opened for reading: its heading, the 0-based index its
 * body starts at, the body's lines, those lines with fences and comments cut
 * to null, every such heading found, and a problem when a fence or comment is
 * left open. A subsection written under Workflows is prose, and a body handed
 * in without any `##` heading is taken to be that section already. Shared by
 * the work list and the operating envelope, so both are found and cut by one
 * rule.
 */
// governs: B-80aec9c3, B-72cb174a, B-de320a62
function openSpecificationSubsection(text, matches) {
  const lines = String(text).split(/\r?\n/);
  const { headings, unplacedHeadings: ambiguous } = scanDocument(lines);
  // Only the third section is read. When the text handed in is a whole plan
  // document, the subsection must stand under `## Specifications` (or
  // `## Verification` on a defect-rooted plan) and before the next `##`; a
  // `### Work` written under Workflows is prose, and a body handed in without
  // its `##` heading is taken to be that section already.
  const inThirdSection = thirdSectionContains(headings, lines);
  const found = headings.filter((entry) => entry.level === 3 && matches(entry.title) && inThirdSection(entry.index));
  // A line this scan cannot place inside the third section leaves that
  // section's subsection boundaries unknown, so every subsection read from it
  // is refused rather than read short. Only a line inside it, bounded by headings at the margin
  // (which are never unplaced), leaves that section's own boundaries unknown.
  const unplaced = ambiguous.filter(inThirdSection).map((index) => ({ line: index + 1, text: lines[index].trim(), expected: "a heading at the left margin, or the line without a leading #; a # line indented one to three spaces may be a heading or a list item's text, and a setext heading cannot end Specifications" }));
  const problems = [...unplaced];
  if (!found.length) return { lines, found, heading: null, start: 0, body: [], visible: [], problems };
  const heading = found[0];
  const next = headings.slice(headings.indexOf(heading) + 1).find((entry) => entry.level <= 3);
  const start = heading.index + 1;
  const end = next ? next.index : lines.length;
  const body = lines.slice(start, end);
  // The rows are read with fences and comments cut, as the scanner sees them:
  // a row inside a fenced example is not a row. A fence or comment left open
  // is a problem whether or not the placeholder is still in place: only the
  // untouched stub is exempt, and a stub with an open fence is not untouched.
  // A comment opened on the heading line itself (`### Work <!-- …`) is
  // still open when the body starts: the heading's own tail decides the
  // state the body is read in.
  const headingState = { open: false };
  cutComments(lines[heading.index], headingState);
  const { visible, unclosed, ends } = visibleLines(body, headingState.open ? { open: true, at: 0, text: lines[heading.index].trim() } : null);
  if (unclosed) problems.push({ line: start + unclosed.offset + 1, text: unclosed.text, expected: unclosed.kind === "fence" ? "a closing fence before the subsection ends" : "a closing --> before the subsection ends" });
  return { lines, found, heading, start, body, visible, ends, problems };
}

/** The heading of a plan's optional operating-envelope subsection. */
// governs: B-72cb174a
export const ENVELOPE_HEADING = "Operating envelope";

/** Is this heading the envelope subsection's, in any spelling a reader sees as the same? */
// governs: B-72cb174a
function isEnvelopeHeading(title) {
  const bare = String(title).replace(/[*_`~]/g, "").replace(/[\s:.]+$/, "").trim();
  return bare.toLowerCase() === ENVELOPE_HEADING.toLowerCase();
}

/** A row: `- **narrow|widen|remove** — …`, segments split on an em-dash or `--` between spaces. */
// governs: B-72cb174a
const ENVELOPE_ROW = /^\s*- \*\*(.+?)\*\*\s+(?:—|--)\s+(.+)$/;

/**
 * Reads a plan's `### Operating envelope` subsection: one row per line,
 * `- **narrow** — ENV-id — area — statement`, `- **widen** — …`, or
 * `- **remove** — ENV-id`. Returns `{ state, count, delta, problems }`:
 * `stub` when there is no subsection or it holds no row, `authored` when
 * every row parsed, `unreadable` when a row began with `- **` and did not
 * parse, named a kind other than the three, or the document holds two such
 * subsections. Each problem names its 1-based line, the text and the form
 * expected. Never refuses: conversion decides what an unreadable one costs.
 */
// governs: B-72cb174a
export function parseOperatingEnvelope(text) {
  const { lines, found, start, visible, problems } = openSpecificationSubsection(text, isEnvelopeHeading);
  const delta = { narrow: [], widen: [], remove: [] };
  const answer = (state) => ({ state: problems.length ? "unreadable" : state, count: delta.narrow.length + delta.widen.length + delta.remove.length, delta, problems });
  if (!found.length) return answer("stub");
  if (found.length > 1) {
    problems.unshift({ line: found[1].index + 1, text: lines[found[1].index], expected: `one \`### ${ENVELOPE_HEADING}\` subsection; this is the second` });
  }
  const form = "- **narrow|widen** — ENV-id — area — statement, or - **remove** — ENV-id";
  visible.forEach((line, offset) => {
    // Every list item in the subsection is a row: one that is not in the
    // form refuses rather than vanishing, so a stated restriction is never
    // dropped silently. So is a line that opens with a row kind
    // and a dash. Other prose around the rows is allowed.
    if (line === null) return;
    const looksLikeRow = /^\s*(?:[-*+]|\d+[.)])\s/.test(line) || /^\s*[*_`]*(?:narrow|widen|remove)[*_`]*\s+(?:—|--)\s/i.test(line);
    if (!looksLikeRow) return;
    const lineNumber = start + offset + 1;
    const match = ENVELOPE_ROW.exec(line);
    const kind = match ? match[1].trim().toLowerCase() : null;
    if (!match || !["narrow", "widen", "remove"].includes(kind)) {
      problems.push({ line: lineNumber, text: line.trim(), expected: form });
      return;
    }
    const segments = match[2].split(/\s+(?:—|--)\s+/).map((part) => part.replace(/^`|`$/g, "").trim());
    if (kind === "remove") {
      if (segments.length !== 1 || !ENVELOPE_ID.test(segments[0])) {
        problems.push({ line: lineNumber, text: line.trim(), expected: "- **remove** — ENV-id" });
        return;
      }
      delta.remove.push(segments[0]);
      return;
    }
    const [id, area, ...rest] = segments;
    const statement = rest.join(" — ").trim();
    if (!ENVELOPE_ID.test(id || "") || !ENVELOPE_AREAS.includes(area) || !statement) {
      problems.push({ line: lineNumber, text: line.trim(), expected: `- **${kind}** — ENV-id — ${ENVELOPE_AREAS.join("|")} — statement` });
      return;
    }
    delta[kind].push({ id, area, statement });
  });
  return answer(delta.narrow.length + delta.widen.length + delta.remove.length ? "authored" : "stub");
}

/** The heading of a plan's `### Input forms` subsection. */
// governs: B-cb38097d
export const INPUT_FORMS_HEADING = "Input forms";

/** The line that opens the departures list under the rows. */
// governs: B-cb38097d
const DEPARTURES_LEAD = "Departs from the obvious";

/**
 * The `### Input forms` subsection `plan new` and `idea to-plan` write, above
 * the `### Work` list in Specifications. Its placeholder opens with
 * `PLACEHOLDER_PREFIX`, so the subsection reads `stub` until a person
 * replaces it.
 */
// governs: B-cb38097d
export const INPUT_FORMS_STUB = [
  `### ${INPUT_FORMS_HEADING}`,
  "",
  `${PLACEHOLDER_PREFIX} — one row for every input this work reads and does not control, in the`,
  "house form",
  "`- **<input>** — <type or usage> — accepts: <forms> — because: <reason> — otherwise: <refusal code or fallback>`,",
  "then a line reading **Departs from the obvious** and under it one item per place where what",
  "you accept is narrower or wider than a person would assume from the type alone, or",
  "`_None: every input follows its type's convention._`. Replace this paragraph._",
].join("\n");

/** Is this heading the Input forms subsection's, in any spelling a reader sees as the same? */
// governs: B-cb38097d
function isInputFormsHeading(title) {
  const bare = String(title).replace(/[*_`~]/g, "").replace(/[\s:.]+$/, "").trim();
  return bare.toLowerCase() === INPUT_FORMS_HEADING.toLowerCase();
}

/** The one house form of a row: five parts, em-dash separated, the last three labelled in order. */
// governs: B-cb38097d
const INPUT_FORM_ROW = /^\s*- \*\*(.+?)\*\*\s+—\s+(.+?)\s+—\s+accepts:\s+(.+?)\s+—\s+because:\s+(.+?)\s+—\s+otherwise:\s+(.+?)\s*$/;

// governs: B-cb38097d
const INPUT_FORM_EXPECTED = "- **<input>** — <type or usage> — accepts: <forms> — because: <reason> — otherwise: <refusal code or fallback>";

/**
 * Reads a plan's `### Input forms` subsection. Returns `{ state, count,
 * departures, departure_items, rows, problems }`: `state` is `stub` when there is no
 * subsection, or its placeholder still stands with no row under it, and
 * `authored` otherwise. Above the `**Departs from the obvious**` line every
 * list item (`-`, `*`, `+` or numbered) is a row and must be in the house
 * form; one that is not is a problem naming its 1-based line, never a row
 * read by guesswork. Below that line every list item is a departure;
 * `departure_items` holds each one's text, list marker and surrounding
 * emphasis stripped. Other
 * prose is ignored. A second such subsection is a problem. Never refuses:
 * conversion decides what a problem costs.
 */
// governs: B-cb38097d, B-2ad140d5
export function parseInputForms(text) {
  const { lines, found, start, body, visible, problems } = openSpecificationSubsection(text, isInputFormsHeading);
  const rows = [];
  const departureItems = [];
  const answer = (state) => ({ state, count: rows.length, departures: departureItems.length, departure_items: departureItems, rows, problems });
  if (!found.length) return answer("stub");
  if (found.length > 1) {
    problems.unshift({ line: found[1].index + 1, text: lines[found[1].index], expected: `one \`### ${INPUT_FORMS_HEADING}\` subsection; this is the second` });
  }
  let inDepartures = false;
  visible.forEach((line, offset) => {
    if (line === null) return;
    const bare = line.replace(/[*_`]/g, "").replace(/[\s:.]+$/, "").trim();
    if (bare.toLowerCase() === DEPARTURES_LEAD.toLowerCase()) {
      inDepartures = true;
      return;
    }
    if (!/^\s*(?:[-*+]|\d+[.)])\s/.test(line)) return;
    if (inDepartures) {
      departureItems.push(departureText(line));
      return;
    }
    const match = INPUT_FORM_ROW.exec(line);
    if (!match) {
      problems.push({ line: start + offset + 1, text: line.trim(), expected: INPUT_FORM_EXPECTED });
      return;
    }
    const [input, usage, accepts, because, otherwise] = match.slice(1).map((part) => part.trim());
    // A part holding only whitespace is an empty part, and an empty part is
    // outside the form: refused here by line, not left to the schema.
    if (![input, usage, accepts, because, otherwise].every(Boolean)) {
      problems.push({ line: start + offset + 1, text: line.trim(), expected: `${INPUT_FORM_EXPECTED}, every part non-empty` });
      return;
    }
    rows.push({ input, usage, accepts, because, otherwise });
  });
  return answer(!rows.length && !problems.length && opensWithPlaceholder(body) ? "stub" : "authored");
}

/**
 * A departures list item as prose: its list marker gone, `**` removed, and
 * one layer of `*` or `_` emphasis around the whole item dropped, so
 * `- _None: every input follows its type's convention._` reads as the
 * sentence inside it.
 */
// governs: B-2ad140d5
function departureText(line) {
  const item = line.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "").replace(/\*\*/g, "").trim();
  const wrapped = /^([*_])(.*)\1$/.exec(item);
  return (wrapped ? wrapped[2] : item).trim();
}

/** One row back in the house form, as the brief prints it. */
// governs: B-cb38097d
export function renderInputFormRow(row) {
  return `- **${row.input}** — ${row.usage} — accepts: ${row.accepts} — because: ${row.because} — otherwise: ${row.otherwise}`;
}


/**
 * Reads the `### Work` subsection of a specifications body. Returns
 * `{ state, heading, items, problems }`: `state` is `stub` (no subsection, or
 * its placeholder still in place), `authored` (every row parsed) or
 * `unreadable` (a row began with `- **` and did not parse, a capability or path
 * is not one the controller accepts, a slice is not a positive integer, or the
 * document holds two such subsections). Each item carries its `title`,
 * `capability`, `paths`, `slice` (a number or null), `work_id` (a minted id
 * or null) and the 1-based `line` it stands on within the body handed in, so a
 * caller that knows where the body starts can stamp the row. Every problem
 * names its line, the text found and the spelling expected. Fenced blocks and
 * comments are stepped over by the same scanner the behavior delta uses, so a
 * quoted example of the form is an example and not a row.
 */
// governs: B-80aec9c3
export function parseWorkList(specificationsBody, options) {
  const { state, heading, items, problems } = readWorkList(specificationsBody, options);
  return { state, heading, items, problems };
}

/**
 * parseWorkList, with each row's span beside it: `spans` maps a row's
 * 1-based line to `{ end, visible }`, the 1-based last line its visible run
 * stands on (later than `line` when a comment inside the row spans lines)
 * and the text a reader sees of it. The stamper and the approval digest edit
 * a row through this, so they act on the row the reader read.
 */
// governs: B-80aec9c3
function readWorkList(specificationsBody, { capabilities = WORK_CAPABILITIES } = {}) {
  const { lines, found, heading, start, body, visible, ends, problems } = openSpecificationSubsection(specificationsBody, isWorkHeading);
  const spans = new Map();
  const answer = (state, items = [], at = null) => ({ state: problems.length ? "unreadable" : state, heading: at, items, problems, spans });
  if (!found.length) return answer("stub");
  if (found.length > 1) {
    problems.unshift({ line: found[1].index + 1, text: lines[found[1].index], expected: `one \`### ${WORK_HEADING}\` subsection; this is the second` });
  }
  // The placeholder still first makes the list a stub, but only a clean one:
  // rows below it are still read, so a malformed row beside the placeholder
  // is reported rather than hidden by the exemption.
  const placeholderFirst = opensWithPlaceholder(body);
  const items = [];
  visible.forEach((line, offset) => {
    if (line === null) return;
    const lineNumber = start + offset + 1;
    if (!/^\s*- \*\*/.test(line)) return;
    const match = WORK_ROW.exec(line);
    if (!match) {
      problems.push({ line: lineNumber, text: line.trim(), expected: "- **<title>** — <capability> [— <path>, <path>] [— slice <n>]" });
      return;
    }
    const segments = match[3].split(/\s+(?:—|--)\s+/).map((part) => part.trim());
    const item = { title: match[2].trim(), capability: segments[0], paths: [], slice: null, goal_id: null, work_id: null, line: lineNumber };
    spans.set(lineNumber, { end: start + ends[offset] + 1, visible: line });
    if (!item.title) {
      problems.push({ line: lineNumber, text: line.trim(), expected: "a title between the ** marks" });
    }
    if (!capabilities.includes(item.capability)) {
      problems.push({ line: lineNumber, text: line.trim(), expected: `a capability word after the title's dash: one of ${capabilities.join(", ")}` });
    }
    // The form allows one optional path segment and one optional slice or
    // stamp segment, in that order: a second of either, or a slice beside a
    // stamp, is outside the form.
    let pathSegments = 0, ownerSegments = 0;
    for (const segment of segments.slice(1)) {
      const owner = workRowOwner(segment);
      const slice = owner?.slice ? [segment, owner.slice] : null;
      const minted = owner?.work_id ? [segment, owner.goal_id, owner.work_id] : null;
      if (/^WORK-\d{4,}$/.test(segment)) {
        // A stamp conversion wrote names its goal; a bare WORK- id is a hand-written one.
        problems.push({ line: lineNumber, text: segment, expected: "a stamp of the form GOAL-…/WORK-nnnn, as conversion writes it" });
        continue;
      }
      if (/^slice\b/i.test(segment) && !slice) {
        // `slice -1`, `slice two`, `slice` alone: a slice segment that names no positive integer is not a path.
        problems.push({ line: lineNumber, text: segment, expected: "slice <n> with n a positive integer" });
      } else if (slice || minted) {
        ownerSegments += 1;
        if (ownerSegments > 1) { problems.push({ line: lineNumber, text: segment, expected: "one slice <n> or one WORK- stamp per row, not both and not twice" }); continue; }
        if (slice) {
          if (Number(slice[1]) < 1) problems.push({ line: lineNumber, text: segment, expected: "slice <n> with n at least 1" });
          else if (!Number.isSafeInteger(Number(slice[1]))) problems.push({ line: lineNumber, text: segment, expected: `slice <n> with n at most ${Number.MAX_SAFE_INTEGER}` });
          else item.slice = Number(slice[1]);
        } else { item.goal_id = minted[1]; item.work_id = minted[2]; }
      } else {
        pathSegments += 1;
        if (pathSegments > 1) { problems.push({ line: lineNumber, text: segment, expected: "one comma-separated path segment per row, before the slice or stamp" }); continue; }
        if (ownerSegments > 0) { problems.push({ line: lineNumber, text: segment, expected: "the path segment before the slice or stamp segment" }); continue; }
        for (const raw of segment.split(",")) {
          const path = raw.trim().replace(/^`|`$/g, "");
          if (!path) { problems.push({ line: lineNumber, text: segment, expected: "a path between every comma; an empty entry is not a path" }); continue; }
          if (!validWorkPath(path)) problems.push({ line: lineNumber, text: path, expected: "a repository-relative path or glob with forward slashes and no . or .. segment" });
          else item.paths.push(path);
        }
      }
    }
    items.push(item);
  });
  // The same stamp on two rows is a document the reader cannot resolve:
  // conversion writes each stamp once, so the second copy was written by
  // hand, and which of the two rows the item was minted for is not
  // decidable from identical text. Both lines are named.
  const stamps = new Map();
  for (const item of items) {
    if (!item.work_id) continue;
    const key = `${item.goal_id}/${item.work_id}`;
    if (stamps.has(key)) problems.push({ line: item.line, text: key, expected: `a stamp written once; line ${stamps.get(key)} carries the same one` });
    else stamps.set(key, item.line);
  }
  if (placeholderFirst) return answer("stub", [], { line: heading.index + 1 });
  return answer("authored", items, { line: heading.index + 1 });
}

/**
 * The body's lines with fenced blocks, indented samples and comments cut to
 * null, so a caller reads only what a reader of the rendered document reads
 * as live markdown. Mirrors the scanner's own rules for what it steps over.
 */
// governs: B-80aec9c3, B-72cb174a
function visibleLines(lines, openComment = null) {
  // The one visible-text pass every plan reader uses (`visibleScanner`),
  // with no paragraph or list ever open: an indented line outside a comment
  // is a sample here, and inside one indentation means nothing, so an
  // indented `-->` still closes it. A run a comment spanning lines joined is
  // read whole, on the line it began on, so a row keeps the line it was
  // written on; a line holding only a comment is as though it were absent.
  const scan = visibleScanner({ commentOpen: Boolean(openComment), lines });
  const visible = lines.map(() => null);
  // The last line each visible run stands on: a run a comment spans lines
  // joined is read on its first line and ends on the line the comment closes.
  const ends = lines.map(() => null);
  const place = (step) => {
    if (step.kind === "text") { visible[step.origin] = step.visible; ends[step.origin] = step.at; }
    else if (step.kind === "blank") visible[step.at] = "";
  };
  for (const source of lines) place(scan.step(source));
  const open = scan.finish();
  if (open.pending) place(open.pending);
  // A fence or comment still open when the subsection ends hid every row
  // below it: that is a list the controller cannot read, said by line.
  const unclosed = open.fence !== null ? { kind: "fence", offset: open.fence, text: lines[open.fence].trim() }
    // A comment opened on the heading line reports at offset -1: the line above the body.
    : open.comment !== null
      ? { kind: "comment", offset: open.comment, text: open.comment === -1 ? openComment.text : lines[open.comment].trim() }
      : null;
  return { visible, unclosed, ends };
}

/**
 * The path rule a work row's paths follow: repository-relative, forward
 * slashes, no empty, `.` or `..` segment, and no whitespace other than a
 * space. `goal close` applies its fuller rule again when the paths reach it.
 */
// governs: B-80aec9c3
function validWorkPath(path) {
  if (/^\//.test(path) || /\\/.test(path) || /[\t\r\n\f\v]/.test(path)) return false;
  return path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

/** Whether the work list has been written yet: `stub`, `authored` or `unreadable`. */
// governs: B-80aec9c3
export function workListState(specificationsBody, options) {
  return parseWorkList(specificationsBody, options).state;
}

/**
 * A Work row segment that names the row's owner: `slice N` (any letter
 * case, N digits) or the stamp conversion writes, `GOAL-…/WORK-nnnn` in
 * exactly that case. Anything else — `goal-x/work-0001` included — is not an
 * owner and reads as a path. The one matcher the reader, the stamper and the
 * approval digest share, so none of them can call a segment an owner that
 * another reads as a path.
 */
// governs: B-80aec9c3, B-a5fb4bc7
function workRowOwner(segment) {
  const slice = /^slice\s+(\d+)$/i.exec(segment);
  if (slice) return { slice: slice[1] };
  const minted = /^(GOAL-[A-Za-z0-9-]+)\/(WORK-\d{4,})$/.exec(segment);
  if (minted) return { goal_id: minted[1], work_id: minted[2] };
  return null;
}

/**
 * Which characters of a row's raw text (its lines joined on `\n`) a reader
 * sees, decided by cutComments itself — the one comment reader every plan
 * reader uses — so a code span holding `<!-- -->` is text here exactly as it
 * is to the reader. An opener with no `-->` later in the row is literal, as
 * the scanner reads it: the scanner already closed every comment in the run.
 */
// governs: B-09c5907e, B-a5fb4bc7
function rowVisibility(raw) {
  const seen = new Array(raw.length).fill(false);
  const state = { open: false };
  let base = 0;
  for (const line of raw.split("\n")) {
    const after = raw.slice(base);
    cutComments(line, state, (offset) => after.indexOf("-->", offset + 4) === -1, (from, to) => {
      for (let index = from; index < to; index += 1) seen[base + index] = true;
    });
    base += line.length + 1;
  }
  return seen;
}

/**
 * Edit one Work row the reader recognized, on the text a reader sees of it:
 * cut its owner segment (the last `— …` segment, when the reader read one as
 * an owner) and put `insert` where that segment began, or after the row's
 * last visible character when it has none. Only visible characters are cut,
 * so a comment inside or after the row stays whole and outside the stamp.
 * `lines` is the text the reader read, `span` the row's entry from
 * readWorkList; refuses work_unreadable when the row's raw text does not read
 * as the reader read it, rather than write into a row it cannot place.
 */
// governs: B-09c5907e, B-a5fb4bc7
function editWorkRowOwner(lines, item, span, insert) {
  const first = item.line - 1;
  const raw = lines.slice(first, span.end).join("\n");
  const seen = rowVisibility(raw);
  const map = [];
  let shown = "";
  for (let index = 0; index < raw.length; index += 1) {
    if (seen[index]) { map.push(index); shown += raw[index]; }
  }
  const flat = (value) => String(value).replace(/\s+/g, " ").trim();
  if (flat(shown) !== flat(span.visible)) {
    fail("work_unreadable", `the ### ${WORK_HEADING} row on line ${item.line} does not read as its text; no stamp was written`, {
      problems: [{ line: item.line, text: raw, expected: "a row whose comments open and close within it" }],
    });
  }
  const last = shown.search(/\s*$/);
  let from = last;
  if (item.slice !== null || item.work_id) {
    let separator = null;
    for (const found of shown.slice(0, last).matchAll(/\s+(?:—|--)\s+/g)) separator = found;
    from = separator.index;
  }
  const cutStart = from === shown.length ? raw.length : map[from];
  const cutEnd = last === 0 ? 0 : map[last - 1] + 1;
  let edited = raw.slice(0, cutStart) + insert;
  for (let index = cutStart; index < cutEnd; index += 1) if (!seen[index]) edited += raw[index];
  edited += raw.slice(Math.max(cutStart, cutEnd));
  const replaced = edited.split("\n");
  return [...lines.slice(0, first), ...replaced, ...lines.slice(span.end)];
}

/**
 * The same row, stamped with the item conversion minted for it, written as
 * `GOAL-…/WORK-…` so the stamp names the goal the id belongs to (work ids
 * repeat across goals): a `— slice N` segment becomes the stamp, otherwise
 * it is appended after the row's last visible character. Both happen on the
 * text a reader sees, so a comment on the row stays whole and the stamp never
 * lands inside one. Returns the whole document; `line` is the row's 1-based
 * line within `text`, as parseWorkList reports it, and a line holding no row
 * the reader recognizes is refused rather than stamped blind.
 */
// governs: B-09c5907e
export function stampWorkRow(text, line, workId) {
  const lines = String(text).split(/\r?\n/);
  const read = readWorkList(lines.join("\n"));
  const item = read.items.find((entry) => entry.line === line);
  if (!item) {
    fail("work_unreadable", `line ${line} holds no ### ${WORK_HEADING} row to stamp`, { problems: [{ line, text: lines[line - 1] ?? "", expected: "a Work row" }] });
  }
  return editWorkRowOwner(lines, item, read.spans.get(line), ` — ${workId}`).join(String(text).includes("\r\n") ? "\r\n" : "\n");
}

/** The four buckets that subsection partitions the governing behaviors into. */
// governs: B-eca4427d
export const BEHAVIOR_DELTA_BUCKETS = ["keep", "replace", "amend", "establish"];

/**
 * Each bucket's name as the house form spells it. The reader keys everything
 * on the lowercase name; a refusal quotes this back, because the capital is
 * part of the one spelling that is accepted.
 */
// governs: B-8f1e1c37, B-841accc7, B-0117a540
const BUCKET_TITLES = {
  keep: "Keep", replace: "Replace", amend: "Amend", establish: "Establish",
};

/** A bucket's house-form name, for a reader that has only the lowercase key. */
// governs: B-8f1e1c37, B-841accc7, B-0117a540
export const bucketTitle = (name) => BUCKET_TITLES[name];

/**
 * The buckets whose forecast is that some goal will claim the id — capture it,
 * amend it, or retire it. **Keep** is the one that is not: it forecasts that
 * the rule survives the stream untouched, so an unclaimed Keep id is the
 * forecast holding, not an unkept one. Reading Keep the same way as the other
 * three inverts it, and reports every forecast that held while hiding the one
 * that was broken.
 *
 * A Keep id that *was* claimed is not reported here either. That is the plan's
 * forecast being broken, and it is already caught a step earlier and closer to
 * the decision: `goal close` computes `unforecast_retired` / `unforecast_amended`
 * against the same delta and refuses `plan_divergence_unstated` until the goal
 * states why. This report is about the remainder nothing ever picked up.
 */
// governs: B-0117a540
export const BEHAVIOR_DELTA_CLAIM_BUCKETS = ["replace", "amend", "establish"];

/**
 * Behavior ids as they appear inside prose — the scanning twin of core's
 * anchored `BEHAVIOR_ID_PATTERN`, which matches a whole string. Backticks
 * around an id in markdown are not word characters, so `\b` finds it either
 * way.
 */
// governs: B-8f1e1c37, B-95c348cb
const BEHAVIOR_ID_SCAN = /\bB-[0-9a-f]{8}\b/g;

/**
 * Goal ids as they appear inside prose, so a stream plan can say which of the
 * goals it emitted owns an entry. Both minted shapes, the same two `survey.mjs`
 * accepts when it lists goal directories.
 */
// governs: B-8f1e1c37
const GOAL_ID_SCAN = /\bGOAL-(?:[0-9]{4}-[0-9]{2}-[a-z0-9][a-z0-9-]*[a-z0-9]|[0-9]{4,})\b/g;

/** A bucket a plan named nothing under, and the shape every bucket returns. */
// governs: B-8f1e1c37
const emptyBucket = () => ({ ids: [], entries: 0, unnamed: 0, owners: {} });

/**
 * **The house form**: the one spelling of a bucket lead this reader opens a
 * bucket from, and the one `plan new` and `plan specify` write.
 *
 * ```
 * **Keep** — the author's own words
 * ```
 *
 * Exactly that, at the head of a line with nothing but indentation in front of
 * it: two asterisks, the bucket's name spelled `Keep`, `Replace`, `Amend` or
 * `Establish`, two asterisks, and then either the end of the line or a
 * separator — any character that is neither a letter nor a digit — and
 * whatever the author wants to say after it. The line is read as it was
 * typed: no HTML is folded into markdown for it, no link wrapper is taken
 * off, no character reference is decoded, no look-alike is normalised.
 *
 * **Recognition is closed.** Sixteen rounds of this goal each widened an open
 * recogniser to catch one more spelling of a bucket label out of markdown's
 * inline vocabulary — the emphasis characters, `<b>`, a link, a code span, a
 * strikethrough, a character reference, a footnote marker, a fullwidth colon,
 * a table cell, a heading, a blockquote — and each widening was falsified by
 * the next cell of the same unbounded space. The round that ended it proved
 * the requirements incompatible: `` `Amend` is the command that does it ``,
 * `` **`Amend`** and why `` and `Keep the exporter fast` are the same shape —
 * a name, then the author's own words — and the document does not distinguish
 * them. No recogniser can both read every spelling of a label and leave every
 * sentence alone, so "no answer depends on the wrapper" and "no promise is
 * silently lost" cannot both be maximised by widening.
 *
 * The way out is not a better recogniser. **GDD writes these documents.**
 * `plan new` emits the subsection and `plan specify` fills it, so the input is
 * the controller's to close: emit one spelling, accept exactly that, and
 * refuse every other one by name and line. The open problem becomes a closed
 * one and the whole class retires — a spelling nobody has thought of yet is
 * not the house form either, so it is refused rather than guessed at.
 *
 * **What the closure costs, and who pays it.** An author who hand-writes
 * `__Amend__ — \`B-…\``, `<b>Amend</b> — …`, `**Amend —** …`, `**Amend:**`,
 * `[**Amend**](#amend)` or `| Amend | \`B-…\` |` is refused, by name and by
 * line, with the house form quoted back. That is one edit and one refusal, and
 * it is the direction that is visible. What it buys is that the alternative —
 * the same label absorbed into whichever bucket stood above, which is usually
 * Keep, which nothing measures — is gone: there is no spelling left that is
 * read *as something else*. Every spelling but one now gets the same answer.
 *
 * An author who never learns this rule pays nothing, because they never write
 * the lead themselves: it is already in the document the controller wrote.
 *
 * **The tail is unconstrained past its first character**, and that is what
 * keeps prose safe on the other side. `**Keep** the exporter fast` is not a
 * lead — the tail opens on a letter, so the emphasis is on a word of a
 * sentence rather than on a label — while `**Keep** — …`, `**Keep**: …`,
 * `**Keep** (this slice) — …` and a bare `**Keep**` over a list all are. The
 * separator is not enumerated, for the reason every enumeration here failed:
 * a list of punctuation is always short by one.
 */
// governs: B-8f1e1c37, B-eeb1f9f4
const BUCKET_LEAD_IN = /^\*\*(Keep|Replace|Amend|Establish)\*\*([\s\S]*)$/u;

/** The house form, as a plan author is told to write it. */
// governs: B-8f1e1c37, B-eeb1f9f4
export const bucketLeadForm = (name) => `**${BUCKET_TITLES[name]}** — …`;

/**
 * Markdown's other spelling of emphasis, which is not markdown at all: a
 * markdown document may write its bold and its italic as raw HTML, and
 * `<b>Amend</b> — \`B-abc12345\`` renders to the very pixels `**Amend** —
 * \`B-abc12345\`` does. A reader of the plan cannot tell the two apart, so a
 * parser that opens a bucket from one and confidently loses the other is
 * answering a question about the source that nobody writing the plan asked.
 *
 * The tags are rewritten to `**` rather than cut, and the difference no longer
 * decides anything: `headWord` takes every leading markup character off before
 * it reads the first word, so `<b>Amend</b>` and `**Amend**` reach the
 * noticing rule as the same word either way. Rewriting is kept because it is
 * what a reader of the rendered document sees — the tag *is* emphasis — and
 * because `plain` feeds more than one rule. Nothing here opens a bucket: only
 * `BUCKET_LEAD_IN` does, off the line as it was typed.
 *
 * The four tags are the ones that mean emphasis. `<span>`, `<code>` and
 * `<details>` do not, and a line opening with any of them is still the raw
 * HTML this reader says it has no rule for.
 */
// governs: B-eeb1f9f4
const HTML_EMPHASIS = /<\/?(?:b|strong|i|em)>/gi;

/** A line with its HTML emphasis written the way markdown would have. */
// governs: B-eeb1f9f4
const unhtml = (text) => String(text).replace(HTML_EMPHASIS, "**");

/**
 * A markdown link, inline or reference, replaced by the text a reader sees.
 *
 * `[**Amend**](#amend) — \`B-abc12345\`` renders to the same pixels as
 * `**Amend** — \`B-abc12345\`` with an underline under the word, and it is the
 * spelling a plan actually grows into: a table of contents, an anchor beside
 * each bucket, or an editor that auto-links a heading reference all produce
 * it. The destination is the author's cross-reference and the text is the
 * label, so the wrapper comes off before the label rules run — the same move
 * `unhtml` makes for `<b>`, and for the same reason. What is left is asked the
 * ordinary questions, so the head of a line opens its bucket, an item, a cell,
 * a quote and a heading are unsure, and nothing here is a fifth way to open a
 * bucket.
 *
 * Both spellings, because which one an author reached for is not a difference
 * they meant: `[text](dest)`, with or without a quoted title, and the
 * reference forms `[text][label]` and `[text][]`. The text must hold no
 * brackets of its own, which is what keeps a task list's `- [ ] **Amend**`
 * untouched — a checkbox is followed by neither `(` nor `[`.
 */
// governs: B-eeb1f9f4
const MARKDOWN_LINK = /\[([^\][]*)\](?:\([^()]*\)|\[[^\][]*\])/g;

/**
 * The same link written as raw HTML, for the reason `unhtml` gives: a markdown
 * document may write its links either way and the two render to the same
 * pixels. `<a href="#amend">Amend</a> — \`B-abc12345\`` is the anchor an editor
 * writes when it links a heading, and reading it differently from
 * `[Amend](#amend) — \`B-abc12345\`` answers a question about the source that
 * nobody writing the plan asked. It cuts both ways: `Amend<a href="#f1">1</a>`
 * renders the digit on the line, welded to the name, so it reads as the word
 * `Amend1` exactly as `Amend[1](#f1)` and the literal `Amend1` already do.
 */
// governs: B-eeb1f9f4
const HTML_LINK = /<a(?:[^<>"']|"[^"]*"|'[^']*')*>([\s\S]*?)<\/a\s*>/gi;

/** A line with its links written as the text they render to. */
// governs: B-eeb1f9f4
const unlink = (text) => String(text).replace(HTML_LINK, "$1").replace(MARKDOWN_LINK, "$1");

/**
 * The line the label rules are actually asked about: its compatibility
 * characters folded to the ones they are, its HTML emphasis written as
 * markdown, and its links written as their text.
 *
 * NFKC is the fold, and it is the whole answer to the look-alike name.
 * `**𝐀𝐦𝐞𝐧𝐝**` in the mathematical-bold block, `Ａｍｅｎｄ` in the fullwidth
 * one, and `Amend：` with a fullwidth colon are one word and one punctuation
 * mark wearing a different coat — a reader of the rendered plan sees `Amend`
 * and a colon, and the characters got there by a copy-paste out of a styled
 * document or a CJK keyboard, never by an intent to hide a bucket. Unicode
 * already publishes which characters those are, so the parser does not have to
 * guess: the fold is the standard's own answer to "is this the same
 * character", and every look-alike gets exactly the answer its ASCII twin
 * gets. `**𝐀𝐦𝐞𝐧𝐝**` at the head of a line opens Amend because `**Amend**`
 * does; `𝐀𝐦𝐞𝐧𝐝` in a list item, a cell, a quote or a heading is unsure
 * because `Amend` is; `Amend：` is unsure because `Amend:` is; and
 * `𝐀𝐦𝐞𝐧𝐝ments to the exporter are out of scope` stays prose, because the
 * bound that keeps `Amendments` prose is applied to the folded word too.
 *
 * The fold is for recognition only. Ids are harvested from the line as it was
 * written, so nothing a plan stores or reports is normalised behind its
 * author's back.
 */
/**
 * A character reference, by its **form** rather than by which name it spells.
 * `&nbsp;`, `&emsp;`, `&ldquo;`, `&#65;` and `&#x41;` are one construct with
 * three spellings, and a markdown document reaches for them the moment it is
 * pasted out of an editor that escapes things.
 */
// governs: B-eeb1f9f4
const CHARACTER_REFERENCE = /&(?:#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[A-Za-z][A-Za-z0-9]{1,31});/;

/**
 * A **numeric** character reference written back as the character it names,
 * and only where that character is a letter or a digit.
 *
 * `&#65;mend` and `&#x41;mend` render as the word `Amend`, and a rule that
 * reads characters cannot see a word spelled that way at all: the reference is
 * five punctuation marks and a number to it. Decoding is the standard's own
 * answer to what those characters are, the same move `NFKC` makes for a
 * look-alike, so the parser does not have to guess.
 *
 * The bound is that only letters and digits come back. `&#42;` is an asterisk
 * and `&#60;` an angle bracket, and writing those back would hand this reader
 * emphasis and tags a reader of the rendered document never sees — the
 * document shows the punctuation literally. They stay as they were written and
 * are read as what they are: dressing in front of a word, by
 * `LEADING_MARKUP`. The named references are left alone for the same reason
 * from the other side — which character `&hellip;` names is a table this
 * parser does not carry, so it is dressing too, and a name whose own letters
 * are written as references is not a spelling anybody writes.
 */
// governs: B-eeb1f9f4
const decodeWordReferences = (text) => String(text).replace(
  /&#(?:([0-9]{1,7})|[xX]([0-9a-fA-F]{1,6}));/g,
  (whole, decimal, hex) => {
    const code = Number.parseInt(decimal ?? hex, decimal ? 10 : 16);
    if (!Number.isFinite(code) || code > 0x10ffff) return whole;
    const character = String.fromCodePoint(code);
    return WORD_CHARACTER.test(character) ? character : whole;
  },
);

/**
 * What a document **raises out of the line** of its own text: `<sup>1</sup>`
 * and `<sub>1</sub>`, and the characters Unicode publishes as the raised and
 * lowered forms of a letter or a digit — `¹`, `²`, `ᵃ`, `ⁿ`, `₁`.
 *
 * A marker is what a document hangs off a name to point somewhere else: a
 * footnote number, a reference letter, a dagger. `Amend<sup>1</sup>`,
 * `Amend¹` and `Amend[^1]` are the same pixels, and cutting the raised run is
 * what makes them the same word — `Amend`, which the noticing rule reads as a
 * direction, rather than three different words one of which it does not.
 *
 * The cut has to happen **before** the compatibility fold, and that is the
 * whole reason this rule exists rather than falling out of `NFKC`. The fold
 * writes `¹` back as `1`, so `Amend¹` reaches every rule downstream as the
 * word `Amend1` — a different word, the way `Amendments` is — and a footnote
 * silently turned a bucket's label into prose. Past the fold the marker is
 * gone and nothing can tell it from a digit the author typed.
 *
 * A character is raised when Unicode files it as a modifier letter or as a
 * number that is not a digit **and** folds it to exactly one letter or digit.
 * That is the standard's own answer to "is this a raised form of a letter",
 * asked the same way `NFKC` is asked everywhere else here, so the parser does
 * not carry a list. `¼` folds to three characters and is a quantity, not a
 * marker; `ʼ` and `ー` fold to themselves and are punctuation and a letter's
 * own mark. Both stay as they were written.
 *
 * What a document writes **on** the line stays on it. `Amend&#49;`,
 * `Amend&#x31;` and `Amend<a href="#f1">1</a>` all render the digit at the
 * baseline, welded to the name, and all three read as the word `Amend1` —
 * which is the same answer the literal `Amend1` gets, and the bound that keeps
 * `Amendments` prose.
 */
// governs: B-eeb1f9f4
const RAISED_ELEMENT = /<(sup|sub)(?:[^<>"']|"[^"]*"|'[^']*')*>[\s\S]*?<\/\1\s*>/gi;

// governs: B-eeb1f9f4
const RAISED_CHARACTER = /[\p{Lm}\p{No}]/gu;

// governs: B-eeb1f9f4
const unraise = (text) => String(text).replace(RAISED_ELEMENT, "").replace(
  RAISED_CHARACTER,
  (character) => {
    const folded = character.normalize("NFKC");
    return folded !== character && [...folded].length === 1 && WORD_CHARACTER.test(folded)
      ? ""
      : character;
  },
);

// governs: B-eeb1f9f4
const WELDED_MARKER = /(?<![\p{L}\p{N}])(Keep|Replace|Amend|Establish|Deliver|Change|Propose)[0-9]+/giu;

// governs: B-eeb1f9f4
const unweld = (text) => String(text).replace(WELDED_MARKER, "$1");

// governs: B-eeb1f9f4
const plain = (text) => unsplit(unweld(unlink(unhtml(
  unraise(decodeLetterReferences(decodeWordReferences(String(text)))).normalize("NFKC"),
))));

/**
 * The named references that name a letter in one of Unicode's mathematical
 * alphabets -- `&Aopf;`, `&Ascr;`, `&Afr;` and their lower-case twins -- written
 * back as the letter `NFKC` folds them to. Those three families are the named
 * references a reader sees as a plain letter; any other name stays dressing.
 */
// governs: B-eeb1f9f4
const decodeLetterReferences = (text) => String(text).replace(
  /&([A-Za-z])(?:opf|scr|fr);/g,
  "$1",
);

/**
 * Inline emphasis or a code span inside a word -- `Am**end**`, `Am_end_`,
 * `Am\`end\`` -- renders the word whole, so the markers standing between two
 * word characters come off -- only a closed pair around the word's own tail,
 * so a code span merely abutting a word (`Amend`B-…``) stays a separate word.
 */
// governs: B-eeb1f9f4
const unsplit = (text) => String(text).replace(
  /(?<=[\p{L}\p{N}])(\*{1,3}|_{1,3}|~{1,2}|`+)([\p{L}\p{N}]+)\1(?![\p{L}\p{N}])/gu,
  "$2",
);

/** What separates a lead-in from a forecast written on the same line. */
// governs: B-8f1e1c37, B-eeb1f9f4
const LEAD_IN_SEPARATOR = /^[\s—–:.,;-]+/;


/** A letter or a digit: what makes the rest of a run words rather than dressing. */
// governs: B-8f1e1c37, B-eeb1f9f4
const WORD_CHARACTER = /[\p{L}\p{N}]/u;

/**
 * Read a bucket lead off a line: which bucket it opens and whatever the line
 * forecasts beside it, or `null` when the line is not the house form.
 *
 * There is one question and it is a question about characters, asked of the
 * line as it was typed. Nothing here consults `plain`: the dressing pipeline
 * feeds the rules that *notice* a bucket label, never the one that opens a
 * bucket, so no wrapper an author reaches for can turn a line into a lead.
 * That separation is what makes the recognition closed — see `BUCKET_LEAD_IN`.
 */
// governs: B-8f1e1c37, B-eeb1f9f4
function readLeadIn(line, vocabulary = BEHAVIOR_VOCABULARY) {
  const match = vocabulary.leadIn.exec(String(line).trim());
  if (!match || !LABEL_SEPARATOR.test(match[2])) return null;
  return {
    name: match[1].toLowerCase(),
    inline: match[2].replace(LEAD_IN_SEPARATOR, "").trim(),
  };
}

/**
 * What has to follow a list item's label for the item to read as a bucket
 * rather than as a forecast about one. `- **Amend** — \`B-abc12345\` is stale`
 * is a bucket written a marker too low; `- **Amend** now takes a flag` is an
 * Establish entry about the `amend` command, and reading it as a bucket would
 * be the confident wrong answer this parser exists to stop giving.
 *
 * The separator is **not enumerated**, for the same reason it is not
 * enumerated inside the run: an enumerated list of punctuation is how
 * `- **Amend** -> \`B-abc12345\``, `- **Amend** | \`B-abc12345\`` and
 * `- **Amend** (\`B-abc12345\`)` stayed confidently lost after the spellings
 * one character away from them were fixed. Anything that is neither a letter
 * nor a digit ends the label; the end of the line ends it too.
 */
// governs: B-eeb1f9f4
const LABEL_SEPARATOR = /^\s*(?:[^\s\p{L}\p{N}]|$)/u;

/**
 * A list marker, ordered or unordered, at the head of a line. Three spaces of
 * indent is markdown's own bound before the marker becomes something else.
 */
// governs: B-8f1e1c37, B-eeb1f9f4
const LIST_MARKER = /^ {0,3}(?:[-*+]|\d{1,9}[.)])\s+/;

/**
 * Ten or more digits and a full stop open no list item -- markdown allows one
 * to nine -- but a reader still sees a number standing in front of the word,
 * so the noticing rule looks past it; a label there is refused, not filed.
 */
// governs: B-8f1e1c37, B-eeb1f9f4
const OVERLONG_MARKER = /^ {0,3}\d{10,}[.)]\s+/;

/**
 * A task list's checkbox, which stands between the marker and the item's own
 * text. `- [ ] **Amend** — \`B-abc12345\`` is the same slip as `- **Amend** —`
 * with a box drawn beside it.
 */
// governs: B-eeb1f9f4
const TASK_BOX = /^\[[ xX]\]\s+/;


/**
 * A line with its blockquote markers cut off the front — **every** one of
 * them, not the first run.
 *
 * `>>` and `> >` are one blockquote nested inside another and render
 * identically; the spaced spelling is the canonical CommonMark form and the
 * one a formatter produces, so it is the likelier of the two to appear by
 * accident. Cutting the markers in a single pass of `>+` handled the
 * run-together spelling and left `> > **Amend** — \`B-abc12345\`` starting
 * with a `>`, which no rule below matches: the bucket read empty,
 * confidently, and the promise on that line was never held to the goal. Three
 * levels, a tab between the markers and a lazy continuation into a nested
 * quote were lost the same way.
 *
 * How deep the nesting goes is not a difference the author of a stray
 * blockquote meant, so it makes no difference here: what is left after the
 * markers is asked the same questions at every depth.
 */
// governs: B-eeb1f9f4
const unquote = (line) => String(line).replace(/^(?:\s*>)+\s*/, "").trim();



/**
 * A pipe that separates two cells of a table row, rather than one written
 * inside a cell with a backslash in front of it.
 */
// governs: B-eeb1f9f4
const TABLE_PIPE = /(?<!\\)\|/;

/**
 * The cells of a line read as a table row, or nothing when it holds no pipe
 * and so is no row at all.
 *
 * A leading pipe is not required: GFM reads `**Amend** | \`B-abc12345\`` as a
 * two-cell row, and requiring the pipe would have left the spelling one
 * character away from the caught one confidently lost — the mistake the
 * enumerated separators kept making.
 */
// governs: B-eeb1f9f4
function tableCells(line) {
  return TABLE_PIPE.test(line) ? line.split(/(?<!\\)\|/) : [];
}


/**
 * Inline markup standing in front of a line's first word, taken off by what
 * the characters **are** rather than by which construct anyone recognised.
 *
 * Every rule above this one names its wrappers: `BUCKET_LEAD_IN` knows
 * asterisks and underscores, `unhtml` knows four tags, `unlink` knows two link
 * spellings, `strip` knows five characters. Each of those lists was complete
 * on the day it was written and short by one the next time somebody looked:
 * a code span around the name, a strikethrough, a link with the emphasis on
 * the outside, the three of them nested. Markdown's inline vocabulary is open
 * — a document may write `<mark>`, `==highlight==`, a footnote reference, a
 * quotation mark, or a construct some renderer adds next year — so a list of
 * wrappers is a list that will be short again. This is the same question asked
 * once, generically: whatever is not a letter and not a digit is dressing, and
 * so is a whole HTML tag, however it is spelled and however many of them are
 * stacked.
 *
 * The tag and the character reference have to come first, and both for the
 * same reason: cut one character at a time, `<u>Amend</u>` stops at the `u`
 * and `&nbsp;**Amend**` stops at the `n`, so the first word of the line reads
 * `u` or `nbsp` — the exact near-miss the enumerated lists kept producing. A
 * tag is read to its closing bracket through any quoted attribute, because
 * `<span title="a > b">` is one tag and not a `<…>` followed by prose; the
 * bracket a rule counts has to be the one the parser of the document counts.
 */
// governs: B-eeb1f9f4
const LEADING_MARKUP = new RegExp(
  `^(?:<(?:[^<>"']|"[^"]*"|'[^']*')*>|${CHARACTER_REFERENCE.source}|[^\\p{L}\\p{N}])+`,
  "u",
);

/**
 * The first word of a line once its dressing is off. Hyphenated straight
 * through, which is the word boundary `BUCKET_LEAD_IN` already draws: `Amend`
 * is a bucket's name and `Amend-the-exporter` is not, and neither is the `B`
 * of `B-abc12345`.
 */
// governs: B-eeb1f9f4
const HEAD_WORD = /^[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*/u;

/** The four directions, as words. */
// governs: B-eeb1f9f4
const BUCKET_NAMES = new Set(["keep", "replace", "amend", "establish"]);

/**
 * What the delta reader reads under `### Behavior delta`: its heading, its
 * four buckets, the house-form lead-in that opens one, and the behavior ids
 * it harvests. `parseDelta` takes a vocabulary so the Outcome delta is read
 * by the same rules rather than by a second parser.
 */
// governs: B-8f1e1c37, B-eeb1f9f4
const BEHAVIOR_VOCABULARY = {
  heading: BEHAVIOR_DELTA_HEADING,
  buckets: BEHAVIOR_DELTA_BUCKETS,
  titles: BUCKET_TITLES,
  names: BUCKET_NAMES,
  leadIn: BUCKET_LEAD_IN,
  idScan: BEHAVIOR_ID_SCAN,
};

/**
 * Outcome ids as they appear inside prose. A plan may name an outcome by any
 * unambiguous fragment, as every command does; four hex digits is the least
 * this reader takes for one, so a seed label such as `O-1` is never read as
 * an id.
 */
// governs: B-f6c1eb0b
const OUTCOME_ID_SCAN = /\bO-[0-9a-f]{4,8}\b/g;

/**
 * The Outcome delta's vocabulary. It stands directly above the Behavior delta
 * (`above`), so the lines below it are that subsection's prose, and only a
 * house-form lead-in there counts as one of its buckets stranded outside it.
 * `namesUnnamed` has the reader hand back each entry naming no id, so a
 * conversion can name every Propose item not yet proposed.
 */
// governs: B-f6c1eb0b
const OUTCOME_VOCABULARY = {
  heading: OUTCOME_DELTA_HEADING,
  buckets: OUTCOME_DELTA_BUCKETS,
  titles: { deliver: "Deliver", change: "Change", propose: "Propose" },
  names: new Set(OUTCOME_DELTA_BUCKETS),
  leadIn: /^\*\*(Deliver|Change|Propose)\*\*([\s\S]*)$/u,
  idScan: OUTCOME_ID_SCAN,
  above: BEHAVIOR_DELTA_HEADING,
  namesUnnamed: true,
};

/**
 * A plan's `### Outcome delta`, read by the Behavior delta's own reader:
 * `{ state, deliver, change, propose, unproposed, problems }`. `state` is
 * `stub` when the subsection is absent or still opens with its placeholder,
 * `unreadable` when the reader cannot tell what it forecasts (each problem is
 * a sentence naming the line), and `authored` otherwise. Deliver, Change and
 * Propose are the outcome id fragments each bucket names, as written;
 * `unproposed` is each Propose entry naming no id -- an outcome the plan
 * intends to create that `outcome propose` has not yet minted. Never refuses:
 * conversion decides what an unproposed or unreadable delta costs.
 */
// governs: B-f6c1eb0b
export function parseOutcomeDelta(text) {
  const parsed = parseDelta(text, OUTCOME_VOCABULARY);
  const state = !parsed.authored ? "stub" : parsed.confident ? "authored" : "unreadable";
  const ids = (name) => (parsed.authored ? [...parsed.buckets[name].ids] : []);
  return {
    state,
    deliver: ids("deliver"),
    change: ids("change"),
    propose: ids("propose"),
    unproposed: parsed.authored ? [...parsed.unnamed_entries.propose] : [],
    problems: [...parsed.unreadable],
  };
}

/**
 * A line's own text, with the quoting, the list marker and the checkbox off
 * the front and the rest read the way a person reading the rendered plan reads
 * it: the compatibility characters folded, the HTML emphasis and the links
 * written as what they render to, and the numeric character references written
 * back as their letters.
 */
// governs: B-eeb1f9f4
function visibleRun(line) {
  const bare = unquote(String(line));
  const marker = LIST_MARKER.exec(bare) || OVERLONG_MARKER.exec(bare);
  return plain(marker ? unquote(bare.slice(marker[0].length)).replace(TASK_BOX, "") : bare);
}

/**
 * The word a line opens with, with every character of inline dressing in front
 * of it removed generically.
 */
// governs: B-eeb1f9f4
function headWord(line) {
  const word = HEAD_WORD.exec(visibleRun(line).replace(LEADING_MARKUP, ""));
  return word ? word[0].toLowerCase() : "";
}

/**
 * The bucket a run of text names at its head, or the empty string when it
 * names none. The whole of the noticing rule, in one line, asked of a line, of
 * a table cell, and of a heading's title alike — which of the three a bucket's
 * name was written in is not a difference its author meant.
 */
// governs: B-eeb1f9f4
function headBucket(text, vocabulary = BEHAVIOR_VOCABULARY) {
  const head = headWord(text);
  return vocabulary.names.has(head) ? head : "";
}

/**
 * Which bucket this line looks like a label for, as its lowercase name, or the
 * empty string when it looks like no bucket at all.
 *
 * **One question, asked once**: take the line as a reader of the rendered plan
 * sees it — the quoting, the list marker and the checkbox off the front, the
 * HTML emphasis and the links written as what they render to, the character
 * references decoded, the look-alikes folded — then take its first word with
 * every leading markup character removed, and ask whether that word is one of
 * the four directions. If it is, the line is that bucket's label; if it is
 * not, the line is nothing to do with any bucket.
 *
 * This is the whole noticing rule, and it replaces sixteen rounds of them.
 * Each of those answered a **spelling** — an emphasised name, the raw-HTML
 * emphasis that renders to the same pixels, a link around either, a code span,
 * a strikethrough, a heading, a bare `Amend:` label, a list item, a table
 * cell, a blockquote at any depth — and each carried a guard against reading
 * an ordinary sentence as a label: the entry it heads names a behavior id, or
 * the name is the only word on the line, or nothing past the name is the
 * author's own words. Those guards existed because noticing a label **opened**
 * a bucket, and a false open silently takes ids away from the bucket above it,
 * which is usually Keep, which nothing measures.
 *
 * Noticing no longer opens anything. Only `BUCKET_LEAD_IN` does, off the line
 * as it was typed, and a label this rule notices is refused by name and by
 * line with the house form quoted back. So the guards are protecting against a
 * cost that no longer exists, and every one of them was a place an answer
 * could depend on which wrapper an author reached for or on where a list item
 * happened to fall. Dropping them makes the rule strictly wider — the only
 * direction it is safe to be wide in, since the worst it can now do is refuse
 * a line it should have ignored.
 *
 * **What it costs.** A sentence inside the subsection that genuinely begins
 * with one of the four words — `Keep the exporter fast, whatever else moves.`
 * — is refused rather than read as its bucket's prose. That is one
 * `--deviation` line and one reworded sentence, it names the line, and it is
 * the visible direction. What it buys is that there is no longer any spelling
 * of a bucket label that is read as something else: `**Amend**` at the head of
 * a line opens Amend and every other spelling of `Amend` at the head of a line
 * is refused, whatever it is dressed in and whatever stands under it.
 *
 * The rule is asked of a **table row's cells** as well as of the line, because
 * a row's first cell is not always the one carrying the direction: which
 * column does is the author's choice and it is not in the document.
 */
// governs: B-eeb1f9f4
function bucketLabel(line, vocabulary = BEHAVIOR_VOCABULARY) {
  const bare = unquote(line);
  return headBucket(bare, vocabulary) || tableCells(bare).map((cell) => headBucket(cell, vocabulary)).find(Boolean) || "";
}


/** A line that is an emphasis marker and text, with the run still open at its end. */
// governs: B-eeb1f9f4
const OPEN_EMPHASIS_RUN = /^([*_]{1,3})([^*_]+)$/;

/** The head of the next line, up to the marker that closes a run opened above it. */
// governs: B-eeb1f9f4
const CLOSE_EMPHASIS_RUN = /^([^*_]*)([*_]{1,3})/;

/**
 * A bucket's name broken across a line break inside its own emphasis run:
 *
 * ```
 * **Am
 * end** — `B-abc12345` is stale
 * ```
 *
 * Every rule here is a rule about one line, and neither of these two is a
 * label: `**Am` is an emphasis run markdown never closes, and `end** —
 * \`B-abc12345\`` is a sentence. So the promise landed in whichever bucket was
 * open above it — Keep, in the shape this was found in, the one direction
 * nothing measures — and `forecast_unmet` silently never fired for it.
 *
 * The answer is **unsure**, not a fifth way to open a bucket, and the reason is
 * that the rendered document does not say `Amend` either: markdown joins the
 * two lines with a space, so a reader sees `Am end`. The author plainly typed
 * one word and something wrapped it; the document plainly shows two. Neither
 * reading can be had from the text, which is the class this parser answers with
 * one deviation line and a fix that is one edit away — put the name back on one
 * line.
 *
 * The join is narrow on purpose. The whole line has to be the opener and its
 * text, with no second marker anywhere on it, so `- \`B-abc12345\`, which the
 * **exporter` — a run opened mid-sentence and closed on the next line — is not
 * a candidate at all; and the joined result has to read as a bucket label under
 * the ordinary rules, so `**Keep the exporter` / `fast**` stays the sentence it
 * is. The two halves are joined with nothing between them, because the only
 * reading worth asking about is the one where the break fell inside a word.
 */
// governs: B-eeb1f9f4
function wrappedLabel(line, next) {
  const open = OPEN_EMPHASIS_RUN.exec(unquote(line));
  if (!open || !open[2].trim()) return null;
  const tail = unquote(String(next ?? "")).trim();
  const close = CLOSE_EMPHASIS_RUN.exec(tail);
  if (!close) return null;
  return `${open[1]}${open[2].trim()}${close[1]}${tail.slice(close[1].length)}`;
}

/**
 * Is there a bucket standing in `region` — the lines between the end of the
 * Behavior delta subsection and the section boundary below it?
 *
 * A bucket written there was meant for the subsection and landed outside it,
 * so nothing reads it: its ids never reach a bucket, `forecast_unmet` cannot
 * fire for the promise it makes, and the close that should have been refused
 * passes with nothing recorded. `bucketLabel` decides what a bucket looks
 * like, the same rule the segmenter uses one level up, so a lead-in cannot be
 * a bucket inside the subsection and prose outside it.
 *
 * A fenced block, an HTML comment and an indented sample hold no bucket, the
 * rule that holds everywhere else here: a plan showing the form a bucket takes
 * has forecast nothing by showing it, and a comment forecasts nothing because
 * no reader of the plan sees it at all. The region never begins inside any of
 * the three — the heading that opens it was one `scanDocument` could see —
 * so the state starts fresh.
 */
// governs: B-eeb1f9f4, B-a3ada527
function strandedLeadIn(region, vocabulary = BEHAVIOR_VOCABULARY, { houseFormOnly = false } = {}) {
  // The one pass every plan reader uses, with no paragraph or list open: an
  // indented line is a sample, and a fence or comment holds no bucket.
  const scan = visibleScanner({ lines: region });
  const ask = (step) => {
    if (step.kind !== "text") return null;
    // The same question the segmenter asks one level up: a bucket cannot be a
    // bucket inside the subsection and prose outside it.
    // Right below the subsection it is written above (the Outcome delta
    // above the Behavior delta), only a house-form lead-in is counted
    // stranded: that subsection's own prose may open with any word.
    const name = houseFormOnly ? readLeadIn(step.visible, vocabulary)?.name : bucketLabel(step.visible, vocabulary);
    return name ? { name, offset: step.origin, line: step.visible } : null;
  };
  for (const source of region) {
    const found = ask(scan.step(source));
    if (found) return found;
  }
  const { pending } = scan.finish();
  return pending ? ask(pending) : null;
}

/**
 * A list item, with the indentation that decides whether it opens an entry of
 * this bucket or belongs to the entry above it. Ordered and unordered alike:
 * a bucket numbering its forecasts has written a list, and reading `1.` as
 * prose would run the whole list together into one entry.
 */
// governs: B-8f1e1c37, B-eeb1f9f4, B-39e04aee
const BULLET_LINE = /^( *)(?:[-*+]|\d{1,9}[.)])\s+(.*)$/;

/**
 * The word a claim of emptiness opens with, as a whole word. `None-of-the-above`
 * is one word and that word is not `none`, which is why the lookahead is here
 * rather than a `\b` — a hyphen is a word boundary and would have matched it.
 */
// governs: B-8f1e1c37, B-39e04aee
const EMPTY_OPENER = /^(?:none|nothing|nil|n\/a|not\s+applicable|no)(?=\s|$)/i;

/**
 * How long a claim of emptiness may be. A bucket saying it is empty says so
 * in a fragment — `None`, `None yet`, `Nothing to establish`, `No new rules`,
 * `None for this slice` — and a clause that runs on past four words is making
 * a further claim, which is a forecast: `None of the exporter's rules survive
 * the rewrite`. Enumerating the permitted tails instead (`yet|so far|expected`)
 * drew a line no plan author could predict, and every spelling outside the
 * list — `None needed.`, `Nothing new.`, `No behaviors.` — fell through to
 * prose, which is the forgiving direction. The reason a bucket is empty goes
 * behind a dash, a comma, a full stop, or in brackets, all of which are cut
 * before the words are counted, so the bound constrains the claim and not the
 * justification.
 */
// governs: B-8f1e1c37, B-39e04aee
const EMPTY_CLAUSE_WORDS = 4;

/**
 * Where an entry's opening clause ends: a sentence terminator, a list
 * separator, or a dash standing between clauses. A hyphen inside a word
 * ("well-known") is not one, which is why the dash has to be preceded by the
 * start of the entry or a space.
 */
// governs: B-8f1e1c37, B-39e04aee
const CLAUSE_END = /[.!?;:,]|(?:^|\s)[-–—]{1,3}(?=\s|$)/;

/**
 * Does this entry forecast nothing at all — is it the house form for an empty
 * bucket rather than a forecast written in prose?
 *
 * The claim is the entry's opening clause, not the whole entry, because the
 * house form as this repository's own plan writes it carries a justification
 * behind the marker: `- _None._ No behavior in the set becomes wholly false.`
 * A rule matching only the whole entry read that as a sentence naming no id
 * and turned the bucket loose, forgiving every capture — the opposite answer
 * from the bare `- _None._` beside it, and two spellings of one forecast
 * cannot disagree. So: strip the dressing (emphasis, code ticks, a bracketed
 * reason, wrapping brackets), cut at the first sentence terminator or clause
 * dash, and read what is left.
 *
 * What is left is a claim of emptiness when it opens with an emptiness word
 * and stops there — a fragment of at most `EMPTY_CLAUSE_WORDS`. That is a
 * rule rather than a word list, and the word list is what kept giving two
 * spellings of one forecast opposite answers: `No new behaviors.` read as
 * zero while `No behaviors.` read as prose, `None expected.` as zero while
 * `None needed.` as prose. Under the rule both halves of each pair are zero,
 * and the sentences that merely open with the word — `None of the exporter's
 * rules survive the rewrite.`, `Nothing about the importer changes until the
 * exporter lands.`, `No new behaviors are needed for the exporter, but the
 * importer gains one.`, `None-of-the-above handling becomes a rule of its
 * own.` — run on past the bound or do not open with the word at all, and stay
 * the forecasts they are.
 *
 * The bound is the safe way round for the one bucket that reads this. An
 * entry read as nothing is dropped, so misreading a forecast as emptiness can
 * only leave an Establish bucket stricter — a refusal a person answers with
 * `--deviation`. Misreading emptiness as prose turns the bucket loose and
 * forgives every capture with nothing on the event, which is the direction
 * nothing else catches. The recognised spellings are listed in
 * `plan-policy.md`.
 *
 * The distinction is the whole point of the bucket: a plan forecasting
 * nothing and then establishing something has diverged, and reading its
 * `- _None._` as an unnamed sentence would forgive every capture instead.
 */
// governs: B-8f1e1c37, B-39e04aee
function forecastsNothing(text) {
  const bare = String(text).replace(/[`*_~]/g, "").trim();
  if (!bare.length || /^[-–—]+$/.test(bare)) return true;
  const cut = CLAUSE_END.exec(bare);
  let clause = (cut ? bare.slice(0, cut.index) : bare).trim();
  // A bracketed reason behind the marker — `None (this slice only retires)` —
  // is a justification like any other, and only the marker in front of it is
  // the claim. Something has to stand in front of the bracket, or `(none)`
  // would strip itself away to nothing.
  const bracketed = /^(.*\S)\s*[([][^)\]]*[)\]]$/.exec(clause);
  if (bracketed) clause = bracketed[1].trim();
  clause = clause.replace(/^[\s([]+/, "").replace(/[\s)\]]+$/, "").trim();
  if (!EMPTY_OPENER.test(clause)) return false;
  return clause.split(/\s+/).length <= EMPTY_CLAUSE_WORDS;
}

/**
 * A line that is written to be read past rather than read: a blockquote aside
 * beside a list of ids. Its ids still count — `harvestIds` reads every line —
 * but it forecasts nothing of its own.
 */
// governs: B-8f1e1c37, B-eeb1f9f4
const BLOCKQUOTE_LINE = /^\s*>/;

/**
 * Where an indented code block starts, relative to the bucket's own
 * indentation. Markdown spells a sample two ways and only one of them is
 * fenced; the other is a paragraph indented four spaces, and it has to be
 * dropped the same way its fenced twin is or a bucket holding nothing but a
 * sample reads as a prose forecast and turns loose.
 */
// governs: B-8f1e1c37, B-95c348cb, B-eeb1f9f4, B-39e04aee
const INDENTED_CODE = 4;

/**
 * The forecasts a bucket actually makes, one string per entry, and the lines
 * of it whose ids count.
 *
 * Two questions, in order, because the second depends on the first:
 *
 * **Does the bucket enumerate?** A bucket carrying any list item — ordered or
 * unordered, at any indentation — has written its forecasts as a list, and
 * then its entries are exactly its items. Everything else in it is chrome: a
 * label above the list with or without a colon, a note under it, a `**bold**`
 * sub-heading grouping the ids by area, a blockquote aside, a table. Prose
 * beside a list was being counted as a forecast naming no id, which turned a
 * bucket that named every one of its ids loose and forgave every capture —
 * silently, and by a sentence the author wrote as an aside.
 *
 * **A bucket that enumerates nothing has made one forecast.** Its prose is
 * that forecast, all of it together: every paragraph under the lead-in
 * joined, and the lead-in's own text with them when that names an id rather
 * than labelling what follows. Splitting it at the blank lines read an aside
 * beside the ids — `Both land in the same commit.` under a table row, under
 * an id paragraph, or under an id named on the `**Establish**` line itself —
 * as a second entry naming none, which is the same false pass the list rule
 * closes, in the half of the space that rule does not cover. A bucket that
 * has not enumerated has not told its forecasts apart, so nothing here can
 * either; a plan with a forecast it cannot name wants a list, and
 * `plan-policy.md` says so. Joining is the safe way round: it can only turn
 * an unnamed reading into a named one, and named is the strict direction —
 * a refusal a person answers with `--deviation`, never a silent pass.
 *
 * **What starts an entry, in a bucket that enumerates?** Counting every
 * non-blank line made the continuation line of a bullet wrapped at 80 columns
 * into a second entry naming no id, with the same effect. So each line is
 * answered deliberately:
 *
 * - A **blank line** closes the entry above it.
 * - A **list item at the bucket's own level** opens an entry. The level is
 *   the shallowest bullet indentation in the bucket, so a bucket indented as
 *   a whole reads the same as one at the margin.
 * - A **list item indented deeper** is a sub-bullet: it belongs to the entry
 *   above, blank line between or not, because a nested bullet cannot be a
 *   sibling of the list it is nested inside.
 * - A **line with no marker** continues the entry above while that entry is
 *   still open, and continues it across a blank line when it is indented past
 *   the bucket's list level (the loose-list paragraph shape). Four spaces
 *   below a list lands here rather than in `dropSamples`, because markdown
 *   reads it as the item's own paragraph and not as code.
 * - Otherwise a line with no marker is **chrome**.
 * - A **blockquote line** is chrome wherever it sits, and ends the entry
 *   above it.
 * - When nothing under the lead-in produced an entry, the lead-in's own text
 *   is the bucket's single entry — unless what followed was dropped rather
 *   than read, in which case the bucket forecast nothing.
 *
 * **A lead-in that claims emptiness has emptied the bucket**, whatever stands
 * under it: `**Establish** — _None._` is the bucket's forecast, and the prose
 * below it is the reason, exactly as the reason written behind the marker on
 * the same line is. This is the one rule that has to be read off the lead-in
 * before anything under it, because the house form — a marker and its
 * justification — is one paragraph that a reader sees identically whether it
 * wraps or not, and where it wrapped decided the answer: unwrapped it read as
 * zero and refused every capture, wrapped it read as a sentence naming no id
 * and forgave every one of them. Two spellings of one forecast cannot give
 * opposite answers, and this is the spelling that renders the same both ways.
 * Zero is also the safe way round for a bucket whose lead-in and body
 * contradict each other: an entry read as emptiness is dropped, which can only
 * leave the bucket stricter, and the ids under it are harvested from the lines
 * regardless of what the entries said.
 *
 * Fenced blocks and HTML comments never reach here: the caller drops them,
 * the same rule `documentHeadings` holds one level up. Neither is a forecast
 * — one is sample text, the other is invisible in the rendered document. The
 * indented spelling of a sample is the caller's blind spot, because whether
 * four spaces is a sample or a list item's own paragraph depends on what
 * stands above it in the bucket; `dropSamples` cuts it here instead, before
 * anything else is read.
 *
 * `unreadable` is the other answer this function gives: what it found in the
 * bucket that none of the rules above covers. It is not a refusal and not an
 * error — it is the reader saying it is unsure, and its caller turns that into
 * a forecast of zero rather than a forecast of whatever the rules happened to
 * produce. See `bucketUnreadable`.
 */
// governs: B-8f1e1c37, B-95c348cb, B-eeb1f9f4, B-39e04aee, B-55f606c0
function readBucket(group, vocabulary = BEHAVIOR_VOCABULARY) {
  const expand = (text) => String(text).replace(/\t/g, "    ");
  const leadIndent = Math.max(expand(group.lead).search(/\S/), 0);
  const { lines, dropped } = dropSamples(group.lines.map(expand), leadIndent);
  const chrome = group.dropped || dropped;
  // The level is the shallowest item in the bucket, read over the whole of it
  // rather than taken from the first one seen, so a sub-bullet written before
  // its parent cannot set it — and over what is left after the samples go,
  // because a bullet inside a sample is not a list item of this bucket.
  let level = null;
  for (const line of lines) {
    const bullet = BULLET_LINE.exec(line);
    if (!bullet) continue;
    level = level === null ? bullet[1].length : Math.min(level, bullet[1].length);
  }
  // The lead-in's own claim of emptiness is read before the lines under it,
  // because the reason it is empty stands under it as often as behind it and
  // a paragraph that wraps is the same paragraph.
  const inline = group.inline.trim();
  const empty = Boolean(inline) && forecastsNothing(inline);
  const read = empty
    ? { entries: [inline], lines }
    : level === null
      ? readProseBucket(group, lines, chrome, vocabulary)
      : readListBucket(group, lines, level, chrome, vocabulary);
  // What the segmenter found and had no rule for, and what the bucket reader
  // could not place while reading it, are one answer: this bucket is not
  // decidable, whichever pass noticed.
  const unreadable = bucketUnreadable(lines, level);
  for (const reason of read.unruled || []) note(unreadable, reason);
  // A lead-in that claims emptiness over a list gives two answers at once:
  // the marker says nothing, the items say something. Reading the marker
  // alone dropped every item silently, and reading the items alone would
  // ignore what the author wrote on the lead; which was meant is not in the
  // document, so the bucket is unsure. Prose under the marker is its reason.
  if (empty && level !== null) {
    note(unreadable, "a list under a lead-in that says it forecasts nothing");
  }
  return { ...read, unreadable };
}

/** One reason, once, in the order it was found. */
// governs: B-eeb1f9f4
function note(reasons, reason) {
  if (!reasons.includes(reason)) reasons.push(reason);
}

/**
 * How much of an offending line a refusal quotes back. Long enough to carry a
 * label and the id beside it, short enough that several of them still read as
 * one sentence.
 */
// governs: B-eeb1f9f4, B-0117a540
const QUOTED_LINE = 72;

/** The line as one run of text, cut where it stops being worth quoting. */
// governs: B-eeb1f9f4, B-0117a540
function quoteLine(line) {
  const text = String(line).trim().replace(/\s+/g, " ");
  return text.length > QUOTED_LINE ? `${text.slice(0, QUOTED_LINE - 1)}…` : text;
}

/**
 * What a bucket label that is not the house form is refused with: the bucket
 * it looks like, the line it stands on, and the one spelling that is accepted.
 *
 * SC-0005's whole content is in this string. A label the reader will not open
 * a bucket from used to be reported as "a bucket label with no rule for it" —
 * true, and useless to the author holding a 90-line subsection, because it
 * named neither which line nor what to write. The parse still forecasts zero
 * for it, which is what keeps the promise from being lost; this is what makes
 * the loss answerable in one edit.
 */
// governs: B-eeb1f9f4, B-0117a540
function notHouseForm(name, number, line, vocabulary = BEHAVIOR_VOCABULARY) {
  return `${quoteLine(line)} on line ${number} is not the house form for `
    + `${vocabulary.titles[name]}; write \`**${vocabulary.titles[name]}** — …\` at the start of a line`;
}

/** The same, for a label written below the heading that ended the subsection. */
// governs: B-eeb1f9f4, B-0117a540
function strandedLabel(name, number, line, vocabulary = BEHAVIOR_VOCABULARY) {
  return `${quoteLine(line)} on line ${number} labels ${vocabulary.titles[name]} outside the `
    + `${vocabulary.heading} subsection; move it under \`### ${vocabulary.heading}\``;
}

/**
 * The constructs a bucket can be written in that this reader has no rule for.
 * Each one is a shape whose forecast the rules above would answer by accident
 * rather than on purpose:
 *
 * - A **raw HTML block** — `<details>`, `<div>`, a `<br>` standing alone. What
 *   a reader of the rendered document sees there is not what these lines say,
 *   and nothing here renders HTML.
 * - A **thematic break or setext underline** — a line of dashes, equals signs,
 *   asterisks or underscores. `scanDocument` settles the two cases it can:
 *   under a plain paragraph a run of dashes or equals signs is a heading and
 *   ends the subsection there, and under a line it will not underline it says
 *   so. What reaches here is the remainder — a run standing after a blank
 *   line, or under a bullet, both of which markdown reads as a rule, which is
 *   chrome. Chrome inside a bucket is still a shape with no rule for what it
 *   contributes to the forecast, so the answer stays unsure.
 * - A **sub-bullet with no parent**: the bucket's first list item is indented
 *   past the bucket's own level, so the list starts nested inside something
 *   that is not there. Every deeper bullet folds into the entry above it, and
 *   here there is no entry above it to fold into.
 *
 * A table is deliberately *not* on this list: its rows are part of the
 * bucket's one prose forecast, which is a rule, written down and tested. The
 * list holds shapes with no rule, not shapes that look unusual.
 *
 * The list is deliberately open. Markdown has one more spelling than any
 * scanner has rules, so the answer to a shape this reader does not know is to
 * say so, not to guess — and the cost of saying so is one `--deviation` line
 * from the closing agent, which is visible and cheap. The cost of guessing is
 * a bucket read loose, which forgives every capture in silence.
 */
// governs: B-8f1e1c37, B-eeb1f9f4
const UNREADABLE_CONSTRUCTS = [
  [/^ {0,3}<[A-Za-z!/?]/, "raw HTML"],
  [/^ {0,3}(?:-{3,}|={3,}|\*{3,}|_{3,})[ \t]*$/, "a thematic break or setext underline"],
];

// governs: B-8f1e1c37, B-eeb1f9f4
function bucketUnreadable(lines, level) {
  const found = [];
  for (const line of lines) {
    for (const [pattern, reason] of UNREADABLE_CONSTRUCTS) {
      if (pattern.test(line)) note(found, reason);
    }
  }
  const first = lines.find((line) => BULLET_LINE.test(line));
  if (level !== null && first && BULLET_LINE.exec(first)[1].length > level) {
    note(found, "a sub-bullet with no entry above it");
  }
  return found;
}

/**
 * Markdown's other spelling of a sample, cut out before anything else is read.
 *
 * A paragraph indented four spaces past the lead-in's own column is a code
 * block, exactly as a fenced one is, and reaching `readBucket` it read as a
 * prose forecast instead — so `**Establish** — new facts.` over an indented
 * sample turned loose where the identical sample inside a fence forecast
 * nothing. Two spellings of one sample cannot give opposite answers, and the
 * cut has to happen before the bucket is asked whether it enumerates, or an
 * indented `- item` inside the sample would answer yes.
 *
 * Where a sample can start is the whole of the rule, and it is markdown's:
 *
 * - Not **inside a paragraph**. Four spaces under a sentence is that sentence
 *   wrapped, and dropping it would drop half a forecast.
 * - Not **under a list**. A list item's content already sits in from the
 *   margin, so four spaces there is the item's own second paragraph — the
 *   loose-list shape — which is why a bucket that has opened a list has no
 *   samples in it at all.
 * - Otherwise, four spaces past the lead-in's column opens one, and it runs
 *   on through its blank lines until a line comes back out of it.
 *
 * Its lines are dropped from the ids as well as the entries, the same as a
 * fenced block's: a plan showing what a bucket looks like has forecast
 * nothing by showing it, including the `B-…` in the example.
 */
// governs: B-8f1e1c37, B-39e04aee
function dropSamples(lines, leadIndent) {
  const indent = leadIndent + INDENTED_CODE;
  const kept = [];
  let dropped = false;
  let block = false;
  let listed = false;
  let sample = false;
  for (const line of lines) {
    if (!line.trim()) {
      block = false;
      kept.push(line);
      continue;
    }
    const column = line.search(/\S/);
    if (sample) {
      if (column >= indent) {
        dropped = true;
        continue;
      }
      sample = false;
    }
    if (!block && !listed && column >= indent) {
      sample = true;
      dropped = true;
      continue;
    }
    if (BULLET_LINE.test(line)) listed = true;
    block = true;
    kept.push(line);
  }
  return { lines: kept, dropped };
}

/**
 * A bucket whose forecasts are its list items.
 *
 * A list that starts under a line this reader called chrome is the shape it
 * has no rule for, and it says so rather than guessing. Two documents are
 * spelled identically here and mean opposite things:
 *
 *     **Establish** — new facts.        **Establish** — new facts.
 *                                       - `B-00000008` the exporter rule
 *     These become facts once the
 *     code lands:                       **Open questions**
 *                                       - whether a header row is a record
 *     - `B-00000008`
 *
 * On the left the line is a label and the list under it is the bucket's; on
 * the right it opens a block that is not the bucket at all, and its bullets
 * are questions rather than forecasts. `**Notes**`, `**Risks:** …` and a
 * plain sentence ending in a colon are all the same line to a parser. Reading
 * them all as chrome donated the right-hand list to Establish as entries
 * naming no id, which turned a bucket that named exactly one id loose and
 * forgave every capture in silence — the direction nothing else catches. So
 * the answer is unsure, the cost is one `--deviation` line, and the fix is to
 * put the label on the `**Establish**` line itself, where it is not a
 * separate block at all.
 */
// governs: B-8f1e1c37, B-39e04aee, B-eeb1f9f4
function readListBucket(group, lines, level, dropped, vocabulary = BEHAVIOR_VOCABULARY) {
  const entries = [];
  // A visible line read as chrome, still unanswered: if a list item opens
  // under it, this bucket holds the ambiguity above and says so.
  const unruled = [];
  // Entries that opened under a line this reader could not place, by index
  // into `entries`.
  const orphans = [];
  let labelled = false;
  const chromeLine = () => {
    labelled = true;
  };
  // Whether anything under the lead-in was dropped rather than read. A label
  // standing over a fenced sample is not a forecast, and neither is one
  // standing over an aside or a comment: the fallback to the lead-in's own
  // text is for a bucket with nothing under it at all.
  let chrome = dropped;
  let open = null;
  const start = (text) => {
    open = [text];
    entries.push(open);
  };
  const continues = (text) => {
    open = entries[entries.length - 1];
    open.push(text);
  };
  for (const line of lines) {
    if (!line.trim()) {
      open = null;
      continue;
    }
    if (BLOCKQUOTE_LINE.test(line)) {
      open = null;
      chrome = true;
      chromeLine();
      continue;
    }
    const bullet = BULLET_LINE.exec(line);
    if (bullet) {
      if (bullet[1].length > level && entries.length) continues(bullet[2].trim());
      else {
        if (labelled) orphans.push(entries.length);
        start(bullet[2].trim());
      }
      continue;
    }
    if (open) {
      open.push(line.trim());
      continue;
    }
    if (entries.length && line.search(/\S/) > level) {
      continues(line.trim());
      continue;
    }
    chrome = true;
    chromeLine();
  }
  const written = entries.map((parts) => parts.join(" ").trim());
  // An entry that opened under an unplaceable line and names no id is where
  // the two readings say opposite things, so that is where the bucket says it
  // cannot tell. Named, they differ only in what an id forgives, and an id
  // that already exists forgives no capture — a capture mints a new one.
  // Unnamed, one reading makes the bucket loose and forgives every capture
  // there will ever be, and the other says the line was never a forecast at
  // all. Nothing decides between them from the text, and the loose answer is
  // the one that costs nothing to be wrong about.
  for (const index of orphans) {
    const text = written[index];
    if (!text || forecastsNothing(text)) continue;
    if (!(text.match(vocabulary.idScan) || []).length) note(unruled, "a list under a line with no rule for it");
  }
  return { entries: written.length ? written : fallback(group, chrome), lines, unruled };
}

/**
 * A bucket that enumerates nothing: one forecast, written as prose.
 *
 * What the lead-in's own text is doing is the whole question here, and there
 * are only three answers it can have — which is why this reader has no unruled
 * path of its own, unlike `readListBucket`. The lead-in is either:
 *
 * - **a claim of emptiness**, in which case the bucket forecasts zero and the
 *   prose under it is the reason. `readBucket` settles that one before this
 *   function is reached, because it holds whether or not the bucket
 *   enumerates;
 * - **a forecast**, which is what naming a behavior id makes it, and then it
 *   is part of the one prose forecast and joins the paragraphs under it; or
 * - **a label** — `**Establish** — new facts.` — and then the prose under it
 *   is the forecast on its own.
 *
 * The last two cannot disagree about what the bucket forecasts. Joined or
 * not, the prose is the same prose: what joining adds is the lead-in's ids,
 * and a bucket with an id in it is measured strictly rather than loosely. So
 * reading a label as a forecast could only make a bucket stricter and reading
 * a forecast as a label could only make it looser, and the id test tells them
 * apart exactly — a label never names an id.
 */
// governs: B-8f1e1c37, B-39e04aee, B-eeb1f9f4
function readProseBucket(group, lines, dropped, vocabulary = BEHAVIOR_VOCABULARY) {
  const prose = [];
  let chrome = dropped;
  for (const line of lines) {
    if (!line.trim()) continue;
    // A blockquote is an aside: it forecasts nothing of its own, and its ids
    // still count, so it leaves the lines but not the prose.
    if (BLOCKQUOTE_LINE.test(line)) {
      chrome = true;
      continue;
    }
    prose.push(line.trim());
  }
  const written = prose.join(" ").trim();
  if (!written) return { entries: fallback(group, chrome), lines };
  // A bare emptiness marker standing as its own paragraph is the claim, and
  // the paragraph below it is its reason: the marker is read on its own.
  const marker = firstParagraph(lines);
  if (marker && marker !== written && forecastsNothing(marker)) return { entries: [marker], lines };
  // A lead-in that names a behavior id has forecast it, and joining it to the
  // prose below is what keeps `**Establish** — `B-…` lands with the exporter.`
  // over a one-line note from reading as an entry naming nothing. A lead-in
  // that names none is a label — `**Establish** — new facts.` — and stays a
  // heading, because joining it would run in front of a `_None._` below and
  // turn a bucket that forecast zero into one forecasting prose, which is the
  // forgiving direction and the one nothing else catches.
  const inline = group.inline.trim();
  const forecasts = (inline.match(vocabulary.idScan) || []).length > 0;
  return { entries: [forecasts ? `${inline} ${written}` : written], lines };
}

/** The first paragraph of a bucket's prose, blockquotes aside, on one line. */
// governs: B-8f1e1c37
function firstParagraph(lines) {
  const paragraph = [];
  for (const line of lines) {
    if (BLOCKQUOTE_LINE.test(line)) continue;
    if (!line.trim()) {
      if (paragraph.length) break;
      continue;
    }
    paragraph.push(line.trim());
  }
  return paragraph.join(" ").trim();
}

/**
 * Nothing under the lead-in produced an entry, so the lead-in is the entry —
 * unless what followed it was dropped rather than read: a fenced or indented
 * sample, an HTML comment, a blockquote aside. None of those forecasts
 * anything, and a bucket holding only one has forecast nothing; falling back
 * to the label there would read `**Establish** — new facts.` as a prose
 * forecast and turn the bucket loose on the strength of its own heading.
 */
// governs: B-8f1e1c37, B-39e04aee, B-eeb1f9f4
function fallback(group, chrome) {
  return chrome ? [] : [group.inline];
}

/** Behavior ids on one line, and the goal ids named beside them, into a bucket. */
// governs: B-8f1e1c37, B-95c348cb, B-0117a540
function harvestIds(bucket, line, vocabulary = BEHAVIOR_VOCABULARY) {
  const named = line.match(vocabulary.idScan) || [];
  if (!named.length) return;
  const owners = line.match(GOAL_ID_SCAN) || [];
  for (const id of named) {
    if (!bucket.ids.includes(id)) bucket.ids.push(id);
    if (!owners.length) continue;
    const assigned = bucket.owners[id] || (bucket.owners[id] = []);
    for (const goalId of owners) {
      if (!assigned.includes(goalId)) assigned.push(goalId);
    }
  }
}

/**
 * A plan's stated forecast of what the work will do to the behavior catalog:
 * the `### Behavior delta` subsection, partitioned into Keep / Replace /
 * Amend / Establish.
 *
 * A forecast, never a contract — nothing here refuses, and a plan that has
 * not written the subsection reads `authored: false` so its reader computes
 * nothing rather than measuring a goal against a stub. `goal close` is that
 * reader: it names the difference between this forecast and what the goal
 * actually did.
 *
 * Buckets are read off the `**Keep**` / `**Replace**` / `**Amend**` /
 * `**Establish**` lead-ins the template asks for, and everything up to the
 * next lead-in belongs to the bucket it opened. Text before the first one is
 * the subsection's own preamble and belongs to no bucket. `ids` is every
 * behavior id anywhere in the bucket, including its prose and the lead-in
 * line: a plan that writes a one-entry bucket inline — `**Amend** —
 * \`B-abc12345\` is stale as written.` — has forecast that id, and dropping it
 * there was silent in the worst direction, a forecast the goal then failed to
 * meet reading as met.
 *
 * `entries` and `unnamed` read the bucket's forecast rather than counting its
 * bullets, because how a forecast is spelled is not what it says:
 *
 * - An **entry** is what starts one at the bucket's own list level, with
 *   everything that hangs off it — its wrapped continuation lines and its
 *   nested sub-bullets — read as part of it rather than beside it. In a
 *   bucket that enumerates, only its items forecast: a label above the list,
 *   a note under it, a bold sub-heading grouping it, a blockquote aside are
 *   chrome. In a bucket that enumerates nothing, its paragraphs are its
 *   entries, because prose alone under a lead-in is the forecast; a lead-in
 *   with nothing under it is the bucket's single entry. `bucketEntries`
 *   answers each shape a bucket can be written in.
 * - An entry that forecasts nothing (`forecastsNothing`: an emptiness word
 *   and nothing more — `_None._`, `None yet`, `n/a`, `No new behaviors.`,
 *   `Nothing to establish.`, `Not applicable.`, a bare dash — with or without
 *   a justification behind it) is not an entry at all. A bucket saying "none"
 *   has forecast zero, and every spelling of nothing has to agree, or
 *   `- _None._` forgives what `**Establish** — _None._` refuses.
 * - `unnamed` counts the entries naming no behavior id, which is how a line
 *   written as a sentence — for a behavior whose id cannot exist until the
 *   code lands — is told apart from one naming ids. Its reader treats a
 *   bucket with any such entry as satisfied by anything; a bucket with none,
 *   empty or all ids, is measured strictly against `ids`.
 *
 * Nothing inside a fenced block or an HTML comment is any of this — not a
 * lead-in, not an entry, not an id. A plan carrying a snippet that shows the
 * form a bucket takes has forecast nothing by showing it, the same rule
 * `documentHeadings` holds for a heading one level up; and a comment forecasts
 * nothing because no reader of the plan can see it at all.
 *
 * The lead-in is a heading when a list follows it and the entry itself when
 * nothing does. Counting its label ("**Establish** — new facts.") as prose
 * would make every ordinary bucket loose, which is why it is read only when
 * it stands alone.
 *
 * `owners` maps a behavior id to the goal-id-shaped tokens on the same line,
 * which is how a stream plan says which of the goals it emitted owns an entry
 * — the plan's `> Goals:` callout lists them, so the assignment is written
 * after the emit that mints the id. These are tokens, not resolved goals: a
 * fragment and a passing prose mention of some other goal look exactly like
 * an assignment here, so the reader decides which of them names a goal that
 * can own anything. An entry naming no goal is unassigned.
 *
 * **`confident` is the answer that matters when the rules above run out.**
 * Markdown has no bottom: there is always one more spelling, and a scanner
 * built out of text heuristics cannot be made complete. Every hole found in
 * this one so far has landed in the same direction — a bucket read as loose
 * prose, which forgives every capture in silence, or a bucket that vanished,
 * which makes `forecast_unmet` silently never fire. Both are false passes
 * nobody sees.
 *
 * So this parser says when it is unsure, and `unreadable` names why:
 *
 * - a fence left open at the end of the subsection or the document,
 * - an HTML comment left open at either,
 * - a construct inside a bucket that `readBucket` has no rule for,
 * - more than one `### Behavior delta` subsection, because which of them the
 *   plan forecast from is not decidable from the document,
 * - a bucket's own name used as a label this reader cannot open a bucket from
 *   — a `#### Amend` heading, a bare `Amend:` line, a list item whose text is
 *   a bucket label (`- **Amend** — \`B-abc12345\``, `1. **Amend** — …`, `-
 *   Amend: …`), any of those inside a blockquote, and the heading that *ends*
 *   the subsection when its whole title is a bucket's name, at whatever level
 *   markdown gives it: `### Amend`, `## Amend`, `Amend` underlined with
 *   dashes. Ending the subsection is what makes that line invisible to every
 *   other check, so it is the expensive spelling rather than a lesser one,
 * - an authored subsection holding list items or behavior ids that opened no
 *   bucket at all,
 * - a run of dashes or equals signs standing under a line `scanDocument` will
 *   not underline — a blockquote, a table row, a lazy list continuation —
 *   where heading and thematic break are both readings and each moves a
 *   boundary the readers downstream only see the far side of,
 * - a subsection that reads unwritten because the heading ending it was made
 *   out of its own first paragraph. `authored: false` with `confident: true`
 *   is a stronger bypass than unsure — `planForecast` returns null for it, so
 *   nothing is measured and nothing rides the close event — and a subsection
 *   whose text became a heading's title has not earned it.
 *
 * The last five are the same class as the first three: the reader has seen
 * something it cannot attribute, and an empty bucket it never opened reads
 * exactly like a bucket the plan wrote nothing in.
 *
 * `confident: false` is not a refusal and not an error. Its reader — `goal
 * close`, through `planDivergence` — turns it into a **forecast of zero** for
 * Establish: every capture is `unforecast_established`, and the close states
 * that with `--deviation`. The cost of a bucket this parser cannot read is
 * therefore exactly one line from the closing agent, and the fix is to write
 * the bucket plainly. That is the opposite of the old cost, where an
 * unreadable bucket read as loose prose and forgave everything.
 *
 * Confidence is a property of the whole subsection, not of one bucket. A
 * construct with no rule in Keep means the segmenter's rules are in question,
 * not that Keep alone is odd; escalating costs one deviation line and
 * scoping it would have to argue that a scanner unsure about one bucket is
 * sure about the next. Nothing about the confident paths changes: ids are
 * still measured strictly, prose still loosely, an explicit none-marker still
 * as zero, and prose still wins in a mixed bucket.
 */
// governs: B-841accc7, B-8f1e1c37, B-95c348cb, B-eeb1f9f4, B-39e04aee, B-55f606c0, B-d60122aa
export function parseBehaviorDelta(text, { throughPlaceholder = false } = {}) {
  return parseDelta(text, BEHAVIOR_VOCABULARY, { throughPlaceholder });
}

/**
 * The scan's doubt that bears on one delta subsection, as the reasons it
 * opens `unreadable` with. A line the heading scan cannot place -- a
 * heading-like line short of its list item's content column, or a run of
 * dashes or equals signs under a line it will not underline -- is doubt about
 * where a boundary stands, and a boundary only matters to this reader inside
 * the section holding the subsection: between the nearest `#` or `##` heading
 * above it and the next one below. Doubt in an earlier or later section, such
 * as a `## Notes` list carrying ` # aside`, moves none of the subsection's
 * boundaries, so it leaves an otherwise readable delta confident -- the same
 * section-bounded rule the Work and acceptance-criteria readers already
 * follow. With no subsection found, the third section is the one asked about,
 * as it is for those readers. One shape is doubt wherever it stands: an
 * unplaced line that would, were it a heading, open a subsection of this
 * vocabulary, since that is a second subsection or the only one. An open
 * fence or HTML comment at the end of the document stays doubt everywhere,
 * because it hides where it began. The reasons keep the scan's order: the
 * underline reason, then the open fence and comment, then each unplaced line.
 */
// governs: B-de320a62, B-8f1e1c37, B-39e04aee
function deltaScanDoubt({ headings, unreadable: open, unplacedHeadings, unplacedVisible, unplacedUnderlines }, lines, subsection, vocabulary) {
  let inScope;
  if (subsection) {
    const above = headings.filter((entry) => entry.level <= 2 && entry.index < subsection.index).at(-1);
    const below = headings.find((entry) => entry.level <= 2 && entry.index > subsection.index);
    const start = above ? above.after : -1;
    const end = below ? below.index : lines.length;
    inScope = (index) => index > start && index < end;
  } else {
    inScope = thirdSectionContains(headings, lines);
  }
  const opensSubsection = (index) => {
    const atx = ATX_HEADING.exec(unplacedVisible.get(index) ?? "");
    return Boolean(atx) && atx[1].length === 3 && isDeltaHeading(headingTitle(atx[2] ?? ""), vocabulary.heading);
  };
  const unreadable = [];
  if (unplacedUnderlines.some(inScope)) note(unreadable, "a run of dashes or equals signs this reader cannot place");
  for (const reason of open) note(unreadable, reason);
  for (const index of unplacedHeadings) {
    if (!inScope(index) && !opensSubsection(index)) continue;
    note(unreadable, `line ${index + 1}: a heading-like line short of its list item's content column cannot be placed`);
  }
  return unreadable;
}

/**
 * The one delta reader, over a vocabulary: the heading it reads under, the
 * bucket names its house form opens, and the ids it harvests. The Behavior
 * delta and the Outcome delta are both read by it, so the two subsections
 * share every rule about fences, comments, samples, lead-ins, stranded and
 * misspelled labels -- one parser, not a second copy of it (plan §1.5).
 */
// governs: B-841accc7, B-8f1e1c37, B-95c348cb, B-eeb1f9f4, B-39e04aee, B-55f606c0, B-d60122aa, B-de320a62
function parseDelta(text, vocabulary, { throughPlaceholder = false } = {}) {
  const lines = String(text).split(/\r?\n/);
  const scanned = scanDocument(lines);
  const { headings } = scanned;
  const headingIndices = new Set(headings.map((entry) => entry.index));
  const delta = headings.filter((entry) => entry.level === 3
    && isDeltaHeading(entry.title, vocabulary.heading));
  const position = headings.indexOf(delta[0]);
  const unreadable = deltaScanDoubt(scanned, lines, delta[0], vocabulary);
  // Two subsections under the same heading are two forecasts, and which one is
  // the plan's is not decidable from the document: the first outranks the
  // second here, so an Amend promise written below reaches nothing and
  // `forecast_unmet` never fires for it — and an illustration of the form
  // written above the real one turns the real one loose. "I cannot tell which"
  // is exactly the answer a hidden fence and a hand-spelled heading already
  // get, so it costs the same one deviation line. Write one subsection.
  if (delta.length > 1) {
    note(unreadable, `more than one ${vocabulary.heading} subsection, on lines `
      + `${delta.map((entry) => entry.index + 1).join(" and ")}`);
  }
  const buckets = Object.fromEntries(vocabulary.buckets.map((name) => [name, emptyBucket()]));
  // Each entry naming no id, by bucket, for a vocabulary whose caller names
  // them back (an Outcome delta's unproposed Propose items).
  const unnamedEntries = Object.fromEntries(vocabulary.buckets.map((name) => [name, []]));
  const answer = (state) => ({
    noted_not_forecast: [],
    noted_under: {},
    ...state,
    confident: unreadable.length === 0,
    unreadable,
    buckets,
    ...(vocabulary.namesUnnamed ? { unnamed_entries: unnamedEntries } : {}),
  });
  if (position === -1) return answer({ present: false, authored: false });
  // The subsection ends where the next heading at its level or above begins:
  // a `####` under it is part of it, a sibling `###` or a new `##` is not.
  const next = headings.slice(position + 1).find((entry) => entry.level <= 3);
  // A bucket's name written as a heading *at or above* the subsection's own
  // level is the same mistake `bucketLabel` catches one level down, and the
  // more expensive one: the subsection ends at that heading, so its line never
  // reaches the segmenter and the label check never sees it. `#### Amend` costs
  // a deviation line and `### Amend` — or `Amend` underlined with dashes —
  // cost nothing, with Amend reading empty and `forecast_unmet` silently never
  // firing for the promise written under it. Asked of every heading between
  // the subsection and the end of the section holding it, because a run of
  // them is one bucket list written a level too high, not one stray heading.
  // The heading that ends the subsection is checked whatever its level — a
  // bucket written as `## Amend`, or as `Amend` underlined with dashes, which
  // markdown reads at level 2 — because ending the subsection is precisely
  // what makes it invisible to every check below. After that one, the scan
  // stops at the section boundary: a `## Keep` further down the document
  // belongs to a section this subsection is not in.
  for (const entry of headings.slice(position + 1)) {
    const named = headBucket(entry.title, vocabulary);
    if (named) note(unreadable, notHouseForm(named, entry.index + 1, lines[entry.index], vocabulary));
    if (entry.level <= 2) break;
  }
  // A bucket written *below* the heading that ended the subsection. The
  // heading is a real one and the parser reads the document correctly — the
  // document is what is wrong — and that is precisely the reason to say
  // something. An entire bucket outside the subsection is read by nobody: its
  // ids never reach `amend.ids`, `forecast_unmet` cannot fire for the promise
  // written there, and a close sails through with nothing on its event. That
  // is the vacuous forecast this mechanism exists to catch, arrived at by a
  // formatting slip instead of by intent, and everywhere else here an
  // ambiguous document costs exactly one `--deviation` line. This one costs
  // the same, and the refusal names what to fix: move the bucket back under
  // `### Behavior delta`.
  //
  // The region starts below that heading — the heading itself belongs to the
  // scan above, which already says when its own title is a bucket's name — and
  // runs to the next `##`. One section boundary is the bound: the heading that
  // ended the subsection is the one that strands a lead-in, whatever its own
  // level, so the section it opens is still the author's near miss, while a
  // `**Keep**` two boundaries down belongs to a part of the document that has
  // plainly moved on.
  //
  // A second `### Behavior delta` is the one heading that ends the subsection
  // without stranding anything: a bucket under it is inside a Behavior delta
  // subsection, and which of the two the plan forecast from is the question
  // `more than one Behavior delta subsection` already asks. Saying the bucket
  // is outside one would be false.
  //
  // That exception is exactly the subsections `delta` holds — level 3, which
  // is the only level this parser reads a subsection at, and the only level
  // the question above is asked of. `# Behavior delta`, `## Behavior delta`
  // and `Behavior delta` underlined with dashes are not second subsections:
  // nothing forecasts from them, so a bucket below one is as lost as a bucket
  // below `# Postscript`, and exempting them by the words in the title alone
  // was silence bought with a heading nobody reads a forecast from.
  if (next && !delta.includes(next)) {
    const boundary = headings.slice(headings.indexOf(next) + 1).find((entry) => entry.level <= 2);
    const region = lines.slice(next.after + 1, boundary ? boundary.index : lines.length);
    const houseFormOnly = Boolean(vocabulary.above) && isDeltaHeading(next.title, vocabulary.above);
    const stranded = strandedLeadIn(region, vocabulary, { houseFormOnly });
    if (stranded) {
      note(unreadable, strandedLabel(stranded.name, next.after + 2 + stranded.offset, stranded.line, vocabulary));
    }
  }
  // The body keeps the lines as they were written. Trimming the joined text
  // stripped the indentation off its first non-blank line, so an indented
  // sample standing at the top of the subsection came out de-indented and was
  // read as live markdown — the one place `**Establish** — new facts.` inside
  // a sample turned a bucket loose while the identical sample one paragraph
  // lower forecast zero. Whether the subsection is authored is a question
  // about its text, so that one is asked of the trimmed join.
  const bodyStart = headings[position].after + 1;
  const body = lines.slice(bodyStart, next ? next.index : lines.length);
  const written = body.join("\n").trim();
  // Whether the placeholder still opens the subsection is read off what a
  // reader sees: a comment before it or inside it, or a line wrap within it,
  // cannot hide it — and cannot pass off a filled subsection as untouched.
  const authored = written.length > 0 && !opensWithPlaceholder(body);
  // `authored: false` with `confident: true` is a stronger bypass than unsure:
  // `planForecast` returns null for it, so nothing is measured, nothing is
  // refused, and nothing rides the close event. A subsection nobody wrote has
  // earned that; a subsection whose own first paragraph became the title of
  // the heading that ends it has not — one line of dashes under the buckets
  // moves a document from "I read it and it promised things" to "nobody wrote
  // it", with no record either way. A setext heading is the only one that can
  // do this, because its title line is inside the region the body was cut
  // from; an ATX heading takes nothing with it. `after !== index` is what
  // tells the two apart.
  if (!authored) {
    if (next && next.after !== next.index) {
      note(unreadable, `a ${vocabulary.heading} subsection ended by an underlined heading made of its own text`);
    }
    // `throughPlaceholder` reads the buckets of a subsection that still opens
    // with its placeholder anyway, by the same rules, for a caller asking
    // whether anything was written under it; `authored` still says false.
    if (!throughPlaceholder) return answer({ present: true, authored: false });
  }
  // Group first, count second: whether a lead-in is this bucket's heading or
  // its whole forecast is only known once the lines under it have been seen.
  const groups = [];
  // The bucket the lines are landing in, which is not always the last one
  // opened: a heading closes the bucket above it, and what follows belongs to
  // no bucket until the next lead-in.
  let current = null;
  const drop = () => {
    if (current) current.dropped = true;
  };
  const keep = (line) => {
    if (current) current.lines.push(line);
  };
  // Every visible line that landed in no bucket at all: the subsection's own
  // preamble, and whatever a heading cut loose from the bucket above it. A
  // bucket reads its own lines; nothing reads these, so what they hold is what
  // the segmenter dropped on the floor.
  // The heading the lines outside every bucket are standing under, and `null`
  // in the subsection's own preamble. Every heading inside the body is one the
  // subsection did not end at, so it is `####` or deeper — a `#### Follow-up`
  // that a person wrote deferred work under. Carrying it costs one variable and
  // saves the reader of `plan close`'s `deferred_behavior_work` the trip back
  // to the document to find out where an id was noted.
  let under = null;
  const outside = [];
  const stray = (line) => {
    if (!current) outside.push({ line, under });
  };
  // A bucket's own name written where no lead-in can open a bucket from it.
  // Checked on every visible line the segmenter did not open a bucket with,
  // inside a bucket as much as outside every one: `Amend: <id>` standing under
  // Keep's list is chrome to this reader and a bucket to everyone else, and
  // the ids under it never reach `amend.ids` — `forecast_unmet` silently never
  // fires for a promise written that way.
  //
  // `next` is the line below it, which is only ever consulted when this one
  // ends with an emphasis run still open — `wrappedLabel` says why a bucket's
  // name broken across a line break is unsure rather than lost.
  const label = (line, next, number) => {
    const named = bucketLabel(line, vocabulary);
    if (named) {
      note(unreadable, notHouseForm(named, number, line, vocabulary));
      return;
    }
    const joined = wrappedLabel(line, next);
    const wrapped = joined ? bucketLabel(joined, vocabulary) : "";
    if (wrapped) note(unreadable, notHouseForm(wrapped, number, joined, vocabulary));
  };
  let paragraph = false;
  let listed = false;
  // The column a sample starts four spaces past. It is the bucket's own
  // lead-in column, so a bucket indented as a whole reads the same as one at
  // the margin — the yardstick `dropSamples` uses on the same lines later.
  let leadIndent = 0;
  // Fences, indented samples and HTML comments are decided by the one pass
  // every reader of a plan uses — see `visibleScanner`. A fence outranks a
  // comment, because inside a sample `<!--` is literal text; an indented
  // sample outranks it for the same reason, and its lines pass through
  // untouched for `dropSamples` to cut a layer down, where the bucket's own
  // list state is known. A comment is invisible: nothing in it is a lead-in,
  // an entry or an id, a comment spanning lines is cut as one piece so it can
  // split no word, and one left open swallows the rest and makes the
  // subsection unsure.
  const scan = visibleScanner({ lines: body });
  const read = (step) => {
    if (step.kind === "fence") {
      drop();
      return;
    }
    if (step.kind === "blank") {
      paragraph = false;
      // Blank lines are kept: a blank is what ends an entry, and dropping them
      // made a wrapped bullet and two separate paragraphs indistinguishable.
      keep(step.raw);
      return;
    }
    if (step.kind === "sample") {
      keep(step.raw);
      return;
    }
    // A comment is invisible in the rendered plan, and so it is here: a line
    // holding nothing but one is as though it were not there — it ends no
    // paragraph, stands in no bucket and is no chrome — and the text either
    // side of one joins as if it were absent.
    if (step.kind === "hidden") return;
    const index = step.at;
    const visible = step.visible;
    const block = step.block;
    // A heading ends the bucket above it. `#### Follow-up` and its list are a
    // block of their own to every reader of the rendered plan — the
    // subsection's own boundary rule one level down — and reading them as
    // more of the bucket above donated their bullets to it as forecasts
    // naming no id, which turned that bucket loose and forgave every capture.
    // Nothing between here and the next lead-in belongs to any bucket.
    if (block && headingIndices.has(bodyStart + index) && ATX_HEADING.test(visible)) {
      current = null;
      // The heading belongs to no bucket, and a heading spelling a bucket's own
      // name is a bucket this reader has no rule for — see `bucketLabel`.
      under = headingTitle(ATX_HEADING.exec(visible)[2]) || null;
      outside.push({ line: visible, under });
      label(visible, undefined, bodyStart + index + 1);
      paragraph = false;
      listed = false;
      // What stands under a heading belongs to no bucket, so no bucket's
      // indentation decides where a sample there starts: the margin does.
      leadIndent = 0;
      return;
    }
    // The house form, and nothing else, opens a bucket. Every other line —
    // including every other spelling of this same label — falls through to
    // `label` below, which says so by name and by line. See `BUCKET_LEAD_IN`.
    const lead = readLeadIn(visible, vocabulary);
    if (lead) {
      current = {
        name: lead.name,
        lead: visible,
        inline: lead.inline,
        lines: [],
        dropped: false,
      };
      groups.push(current);
      // A bucket starts its own block state: what stood above the lead-in
      // belongs to the bucket above it, or to the preamble.
      leadIndent = Math.max(visible.search(/\S/), 0);
      paragraph = false;
      listed = false;
      return;
    }
    if (visible.trim()) {
      paragraph = true;
      if (BULLET_LINE.test(visible)) listed = true;
    }
    label(visible, body[index + 1], bodyStart + index + 1);
    stray(visible);
    keep(visible);
  };
  for (const source of body) {
    read(scan.step(source, { limit: leadIndent + INDENTED_CODE, paragraph, listed }));
  }
  // The same two questions the document scan asks, asked again of the
  // subsection's own lines. In practice they answer together — a fence that
  // never closes swallows the heading that would have ended the subsection, so
  // the body runs to the end of the document — which is why the reasons are
  // worded identically and recorded once.
  const open = scan.finish();
  if (open.pending) read(open.pending);
  if (open.fence !== null) note(unreadable, "unterminated fence");
  if (open.comment !== null) note(unreadable, "unterminated HTML comment");
  // A bucket written in a spelling no lead-in matches opens no bucket at all,
  // and its content lands outside every one of them. Read as it stands that is
  // four empty buckets, confidently: Establish empty is a forecast of zero,
  // which is strict and safe, but Amend and Replace empty read as a plan that
  // promised nothing, and `forecast_unmet` then silently never fires for the
  // promise written there. So a label this reader cannot open a bucket with is
  // an answer of unsure, and so is a subsection with no bucket in it that
  // plainly holds forecasts.
  //
  // `!groups.length` is the whole condition on purpose, and it is not the same
  // rule one level up. With no bucket at all, forecasts on the floor say a
  // bucket was written in a spelling nobody has enumerated, and this is the
  // backstop for the one nobody has found yet. With a bucket present the
  // author has demonstrably written one this reader opens, so an id or a
  // bullet standing outside every bucket names no direction and promises
  // nothing — a `#### Follow-up` list is the shape the heading rule exists to
  // keep out of the bucket above, and a preamble bullet is prose. Firing here
  // would make both unreadable and buy nothing: every spelling that does name
  // a bucket is caught by `label` where it stands.
  if (!groups.length && outside.some(({ line }) => BULLET_LINE.test(line)
    || (line.match(vocabulary.idScan) || []).length)) {
    note(unreadable, "a subsection with no bucket in it");
  }
  for (const group of groups) {
    // A bucket opened twice is one bucket: both lead-ins name the same one.
    const bucket = buckets[group.name];
    const read = readBucket(group, vocabulary);
    harvestIds(bucket, group.lead, vocabulary);
    // The lines the bucket reader actually read: an indented sample is not one
    // of them, so an id inside it is no more forecast than an id inside the
    // fenced spelling of the same sample.
    for (const line of read.lines) harvestIds(bucket, line, vocabulary);
    for (const entry of read.entries) {
      if (forecastsNothing(entry)) continue;
      bucket.entries += 1;
      if (!(entry.match(vocabulary.idScan) || []).length) {
        bucket.unnamed += 1;
        unnamedEntries[group.name].push(entry);
      }
    }
    for (const reason of read.unreadable) note(unreadable, `${group.name} holds ${reason}`);
  }
  // The dead letter. A behavior id written inside the subsection and inside no
  // bucket — under a `#### Follow-up` heading, or as a bullet in the
  // subsection's own preamble — names no direction, so it is no promise and no
  // part of any divergence set: the rule above is right that firing `unreadable`
  // here would cost a deviation line and buy nothing, and the `####` rule exists
  // precisely to keep a follow-up list out of the bucket above it.
  //
  // What was wrong was the next step. The id was computed and then discarded,
  // so an author who wrote deferred behavior work in the one place they would
  // naturally write it got silence: no goal inherits it, `gdd next` never names
  // it, and the parser was the last thing that ever saw it. "Put it in a bucket"
  // is not the answer either, because every bucket is a promise about *this*
  // stream and a follow-up is by definition work this stream is not doing.
  //
  // So it is carried out instead of eaten. `noted_not_forecast` is a record and
  // nothing more: it changes no verdict, refuses nothing, and is measured
  // against nothing. It rides the `plan_divergence` payload and the `gdd plans`
  // row so the next reader of the plan sees the ids the parse found and no
  // bucket claimed.
  //
  // An id a bucket did forecast drops out: that one was claimed, and repeating
  // it here would say the opposite of what this field means. Everything a
  // sample, a fence or an HTML comment holds is already gone before these lines
  // are collected, the rule that holds everywhere else here.
  //
  // `noted_under` is the same finding said with its context: the `####`
  // heading the id was written under, for the ids that had one. It is a second
  // field rather than a richer `noted_not_forecast` because that list's shape
  // is already carried on the `plan_divergence` payload and the `gdd plans`
  // row, and where an id sat is an answer some readers want and none of them
  // need. One scan produces both.
  const forecast = new Set(vocabulary.buckets.flatMap((name) => buckets[name].ids));
  const noted = [];
  const notedUnder = {};
  for (const { line, under: heading } of outside) {
    for (const id of line.match(vocabulary.idScan) || []) {
      if (forecast.has(id) || noted.includes(id)) continue;
      noted.push(id);
      if (heading) notedUnder[id] = heading;
    }
  }
  // Read through a placeholder, the answer also says which lead-ins carry a
  // forecast of their own on the lead line — content the bucket reader may
  // set aside as a label when a sample or an aside stands under it.
  const leads = throughPlaceholder
    ? { leads: groups.map((group) => ({ name: group.name, forecast: Boolean(group.inline.trim()) && !forecastsNothing(group.inline.trim()) })) }
    : {};
  return answer({
    present: true, authored, noted_not_forecast: noted, noted_under: notedUnder, ...leads,
  });
}

/** `<plan>.md` -> `<plan>.prototype.html`, so the pair sorts together. */
// governs: B-941895e2
export function prototypeFileName(planFile) {
  return `${String(planFile).replace(/\.md$/, "")}.prototype.html`;
}

// governs: B-2c50b5aa
const escapeHtml = (text) => String(text)
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/**
 * Concept text goes inside an HTML comment, and the plan's prose belongs to
 * whoever wrote it — including a diagram, a snippet, or the `-->` that would
 * end the comment early and spill markup onto the page. Breaking every run of
 * hyphens and escaping `<` neutralizes that without making the text unreadable.
 */
// governs: B-2c50b5aa
const commentSafe = (text) => String(text).replace(/-(?=-)/g, "&#45;").replaceAll("<", "&lt;");

/**
 * The file `gdd plan prototype` leaves behind. It opens in a browser, says what
 * it is for, and carries the plan's first section — labelled with the heading
 * the caller passes in — and nothing else.
 *
 * This function does not itself know which heading a plan uses; it only
 * prints the one it is handed. Deciding that — "Concept" for an idea-rooted
 * plan, "Diagnosis" for a defect-rooted one — is the caller's job, done with
 * `sectionHeadingFor`. `heading` is required, not defaulted, so a caller that
 * forgets it fails loudly instead of mislabelling a defect plan's stub
 * "Concept" in silence.
 *
 * Deliberately stack-agnostic: no framework, no import map, no section banner,
 * no script of any kind. Those belong to the agent prompt, and an adopter can
 * replace that prompt with one targeting something other than React. A stub
 * carrying React scaffolding would be the controller taking a position on a
 * stack it cannot know, in a file it hands to someone who chose differently.
 */
// governs: B-2c50b5aa, B-519b4faf
export function renderPrototype({ title, concept, plan, heading }) {
  if (!heading) throw new Error("renderPrototype requires a heading");
  const titleHtml = escapeHtml(title);
  return [
    "<!doctype html>",
    `<meta charset="utf-8">`,
    `<title>${titleHtml} — prototype</title>`,
    "",
    "<!--",
    "  Generated by `gdd plan prototype`, and yours to edit from here.",
    "  The controller never rewrites this file, the same way it never",
    "  rewrites a plan's prose.",
    "",
    `  Plan: ${commentSafe(plan)}`,
    "",
    `  ${heading}`,
    ...commentSafe(String(concept).trim()).split("\n").map((line) => `  ${line}`.trimEnd()),
    "-->",
    "",
    `<h1>${titleHtml}</h1>`,
    "<p>Prototype not authored yet — see the plan.</p>",
    "",
  ].join("\n");
}

/** Comma-separated identifiers in a callout, ignoring empties. */
// governs: B-cb5aaf7e
export function splitIds(value) {
  if (!value) return [];
  return String(value).split(",").map((item) => item.trim()).filter(Boolean);
}

// governs: B-278b034b, B-8a1bde7b
export function joinIds(ids) {
  return [...new Set(ids)].join(", ");
}

/** Move the status callout, leaving every other line of the document alone. */
// governs: B-cb5aaf7e
export function withStatus(text, status) {
  if (!PLAN_STATUSES.includes(status)) {
    fail("invalid_value", `a plan status must be one of: ${PLAN_STATUSES.join(", ")}`, { status });
  }
  // The visible `> Status:` line, never a commented or fenced example of one.
  if (!headerCallouts(String(text).split("\n")).some((span) => span.key === "status")) fail("not_a_plan", "the plan has no `> Status:` line to move");
  return withMeta(text, "Status", status);
}

// governs: B-cb5aaf7e, B-5e7c89e4
function editCalloutSpan(lines, span, value) {
  if (value === null) { lines.splice(span.start, span.end - span.start + 1); return; }
  let inserted = false;
  for (let at = span.start; at <= span.end; at += 1) {
    const raw = lines[at];
    const content = Buffer.from(raw.replace(/\r$/, ""));
    const ranges = span.shown[at - span.start].ranges;
    let cursor = 0;
    const pieces = [];
    for (const [from, to] of ranges) {
      pieces.push(content.subarray(cursor, from));
      if (!inserted) {
        const visible = content.subarray(from, to).toString();
        pieces.push(Buffer.from(value + (visible.match(/\s+$/)?.[0] ?? (span.comments.length ? " " : ""))));
        inserted = true;
      }
      cursor = to;
    }
    pieces.push(content.subarray(cursor));
    lines[at] = `${Buffer.concat(pieces).toString()}${raw.endsWith("\r") ? "\r" : ""}`;
  }
}

// governs: B-5e7c89e4
function planLineEnding(text) {
  return String(text).includes("\r\n") ? "\r" : "";
}

/**
 * The digest a plan approval covers: the three section bodies as read,
 * NFC-normalized the way the ready-to-emit grant normalizes them, except that
 * every line parseWorkList recognizes as a Work row loses its trailing owner
 * segment (`— slice N` or `— GOAL-…/WORK-nnnn`). That segment is the only
 * text plan emit and plan to-goal write into a section, so stamping a row
 * leaves a person's approval current; a row's title, capability and paths are
 * still covered, and a line the reader does not recognize is hashed whole.
 * The callout block is outside every section, so writing the approval
 * callouts does not change what they certify.
 */
// governs: B-a5fb4bc7
export function planApprovalDigest(parsed) {
  const canonical = JSON.stringify(["concept", "workflows", "specifications"].map((key) => {
    const body = parsed.sections?.[key]?.body;
    return nfc(key === "specifications" ? withoutWorkRowOwners(body) : body);
  }));
  return `sha256:${createHash("sha256").update(canonical).digest("hex")}`;
}

// governs: B-a5fb4bc7
export const PLAN_APPROVAL_DIGEST_VERSION = "v1";

/**
 * A Specifications body with the owner segment cut from every Work row the
 * reader recognizes, and trailing blanks with it, since stampWorkRow trims
 * them before appending a stamp. Every other line is left as read.
 */
// governs: B-a5fb4bc7
function withoutWorkRowOwners(body) {
  if (typeof body !== "string") return body;
  let lines = body.split("\n");
  const read = readWorkList(body);
  // Bottom up, so an edit never moves a row still to be edited. A row the
  // reader read with no owner is left as written: its last segment is a path.
  // Trailing blanks on a row's lines are cut too, as they always were.
  for (const item of [...read.items].reverse()) {
    const span = read.spans.get(item.line);
    if (item.slice !== null || item.work_id) lines = editWorkRowOwner(lines, item, span, "");
    for (let at = item.line - 1; at < span.end; at += 1) lines[at] = lines[at].replace(/\s+$/, "");
  }
  return lines.join("\n");
}

/**
 * Whether a person's go-ahead covers this plan as it now reads: `none` with
 * no approval, `stale` when any of the three sections changed after it was
 * given, `current` otherwise. `> Approved:` holds `<ISO time> sha256:<hex>`.
 */
// governs: B-a5fb4bc7
export function planApprovalState(parsed) {
  if (!parsed.approvedBy || !parsed.approved) return { state: "none", approved_by: null, approved_at: null };
  const [at, version, digest] = String(parsed.approved).split(/\s+/);
  const legacy = version?.startsWith("sha256:");
  const recordedVersion = legacy ? "legacy" : version;
  const state = recordedVersion !== PLAN_APPROVAL_DIGEST_VERSION ? "stale"
    : digest === planApprovalDigest(parsed) ? "current" : "stale";
  return { state, approved_by: parsed.approvedBy, approved_at: at || null,
    ...(state === "stale" ? { reason: recordedVersion !== PLAN_APPROVAL_DIGEST_VERSION ? "digest version" : "approved text changed" } : {}) };
}

/** Add or replace one `> Key: value` line in the callout block under the title. */
// governs: B-f698eb95, B-cb5aaf7e, B-03eb1908
export function withMeta(text, key, value) {
  const line = `> ${key}: ${value}`;
  const lines = String(text).split("\n");
  const spans = headerCallouts(lines);
  refuseDuplicateCallouts(spans);
  const existing = spans.find((span) => span.key === String(key).trim().toLowerCase());
  if (existing) { editCalloutSpan(lines, existing, line); return lines.join("\n"); }
  if (!spans.some((span) => span.key === "status")) fail("not_a_plan", `the plan has no \`> Status:\` line to attach ${key}`);
  lines.splice(spans.at(-1).end + 1, 0, `${line}${planLineEnding(text)}`);
  return lines.join("\n");
}

/** Remove a callout line. Used when reopening an idea clears Disposition. */
// governs: B-cb5aaf7e, B-03eb1908
export function withoutMeta(text, key) {
  const lines = String(text).split("\n");
  const spans = headerCallouts(lines);
  refuseDuplicateCallouts(spans);
  const existing = spans.find((span) => span.key === String(key).trim().toLowerCase());
  if (!existing) return String(text);
  editCalloutSpan(lines, existing, null);
  return lines.join("\n");
}

// governs: none
export function planAlive(parsed) {
  return !PLAN_TERMINAL.includes(parsed.status) && !parsed.disposition;
}

/**
 * Plan file names under the plans directory, sorted, oldest naming first.
 * A plans path that exists but is not a directory, or that cannot be listed,
 * is a refusal, not an empty list: nothing under it can be read, and saying
 * so beats a raw ENOTDIR or EACCES.
 */
// governs: B-7bbc8bd5
export function planFiles(root) {
  if (!existsSync(root)) {
    // existsSync follows a symlink, so a dangling one reads as absent; lstat
    // tells it apart, and a plans root that points nowhere is a refusal.
    let link = null;
    try { link = lstatSync(root); } catch { return []; }
    if (link.isSymbolicLink()) {
      fail("plans_not_a_directory", `${root} is a symlink to nothing, so no plan under it can be read`, { path: root });
    }
    return [];
  }
  if (!statSync(root).isDirectory()) {
    fail("plans_not_a_directory", `${root} exists but is not a directory, so no plan under it can be read`, { path: root });
  }
  let names;
  // Listing needs read, and opening any plan under it needs search: a folder
  // that grants one without the other is as unreadable as one granting neither.
  try { accessSync(root, fsConstants.R_OK | fsConstants.X_OK); names = readdirSync(root); }
  catch (error) {
    const code = fsErrorCode(error);
    if (!code) throw error;
    fail("plans_unreadable", `${root} cannot be listed (${code})`, { path: root, code });
  }
  return names.filter((name) => name.endsWith(".md")).sort();
}

// governs: none
const READ_SIZE_CODES = ["ERR_STRING_TOO_LONG", "ERR_FS_FILE_TOO_LARGE"];

/**
 * The code of a filesystem refusal (EISDIR, EACCES, ENOTDIR, ...), or null for
 * any other error. A read that failed this way is unreadable state the caller
 * reports; anything else is a controller bug and must still surface.
 */
// governs: none
export function fsErrorCode(error) {
  if (typeof error?.code !== "string") return null;
  if (typeof error.syscall === "string") return error.code;
  // A file too large to read into a string refuses with no syscall.
  return READ_SIZE_CODES.includes(error.code) ? error.code : null;
}

/** Read one plan document from the plans directory. */
// governs: none
export function readPlan(root, file) {
  return readText(join(root, file));
}

/* slice ledger ------------------------------------------------------------ */

/** A deferral, drop or undrop reason is at least this long, as `--unaffected` is. */
// governs: B-5e7c89e4, B-7c5aa89b
export const SLICE_REASON_MINIMUM = 20;

/** The three value forms a `> Slice <n>:` callout may hold, and nothing else. */
// governs: B-5e7c89e4
const SLICE_EMITTED = /^emitted (GOAL-[A-Za-z0-9-]+)( \(cancelled\))?$/;
// governs: B-5e7c89e4
const SLICE_DEFERRED = /^deferred (?:—|--) (.+?)(?: \(undropped by (.+) on (\d{4}-\d{2}-\d{2})\))?$/;
// governs: B-5e7c89e4
const SLICE_DROPPED = /^dropped (?:—|--) (.+)$/;
// governs: B-5e7c89e4
const SLICE_EXPECTED = "Slice <n>: emitted <GOAL-id> [(cancelled)] | deferred — <reason of 20+ characters> | dropped — <reason of 20+ characters>";

/**
 * The `> Slice <n>:` lines of a plan's callout block, read over a closed set
 * of forms. Any line opening `> Slice` that is not exactly one of the three
 * forms is a problem, never skipped: the ledger is the record of what a
 * person decided, and a line the reader cannot read is a decision it cannot
 * see.
 */
// governs: B-5e7c89e4
function sliceLines(text) {
  const lines = String(text).split(/\r?\n/);
  const entries = [];
  const problems = [];
  const { end, visible } = headerVisibility(lines);
  for (let index = 0; index < end; index += 1) {
    // A line in a comment or a fence is an example, never a decision.
    if (visible[index] === null) continue;
    const raw = visible[index];
    // Any spelling a reader could take for a slice callout -- indented, nested
    // quote markers, any case -- is a ledger line, so one outside the exact
    // form is a problem rather than a decision the reader silently skips.
    if (!/^\s*(?:>\s*)+slice\b/i.test(raw)) continue;
    const line = index + 1;
    const key = /^> Slice ([1-9]\d*): (.*)$/.exec(raw);
    if (!key) { problems.push({ line, text: raw, expected: SLICE_EXPECTED }); continue; }
    const value = key[2].trim();
    const slice = Number(key[1]);
    if (!Number.isSafeInteger(slice)) { problems.push({ line, text: raw, expected: `a slice number at most ${Number.MAX_SAFE_INTEGER}` }); continue; }
    let match;
    if ((match = SLICE_EMITTED.exec(value))) {
      entries.push({ slice, line, state: "emitted", goal_id: match[1], cancelled: Boolean(match[2]) });
    } else if ((match = SLICE_DEFERRED.exec(value)) && match[1].trim().length >= SLICE_REASON_MINIMUM) {
      entries.push({ slice, line, state: "deferred", reason: match[1].trim(), ...(match[2] ? { undropped_by: match[2], undropped_on: match[3] } : {}) });
    } else if ((match = SLICE_DROPPED.exec(value)) && match[1].trim().length >= SLICE_REASON_MINIMUM) {
      entries.push({ slice, line, state: "dropped", reason: match[1].trim() });
    } else {
      problems.push({ line, text: raw, expected: SLICE_EXPECTED });
    }
  }
  return { entries, problems };
}

/**
 * A plan's slice ledger: the slice set S(P) and each slice's state. S(P) is
 * every slice an unstamped Work row names, every `> Slice` line, and, on a
 * plan carrying no `> Slice` line, the positions of its `> Goals:` callout
 * (the legacy reading, where the k-th goal emitted was slice k).
 * `goalStatus(id)` answers a goal's stored status, or null when it has none;
 * an emitted slice whose goal is cancelled reads as unemitted with
 * `cancelled_goal`, annotated or not.
 *
 * Returns `{ explicit, slices, problems, contributes }`. `contributes` says
 * whether the plan reports pending slices at all: it is alive, has emitted a
 * goal or carries a `> Slice` line, and its ledger is readable.
 */
// governs: B-5e7c89e4, B-03eb1908
export function readSliceLedger(text, parsed, { goalStatus = null, workItems = null, workProblems = null } = {}) {
  const { entries, problems } = sliceLines(text);
  problems.push(...(parsed.calloutProblems || []));
  const explicit = entries.length > 0 || problems.length > 0;
  const workList = workItems ? { items: workItems, problems: workProblems || [] } : parseWorkList(text);
  for (const problem of workList.problems) {
    problems.push({ line: problem.line, text: problem.text, expected: `a readable ### Work row, since the slices it names count (${problem.expected})` });
  }
  const bySlice = new Map();
  const byGoal = new Map();
  for (const entry of entries) {
    if (bySlice.has(entry.slice)) {
      problems.push({ line: entry.line, text: `> Slice ${entry.slice}`, expected: `one line per slice; line ${bySlice.get(entry.slice).line} already names slice ${entry.slice}` });
      continue;
    }
    bySlice.set(entry.slice, entry);
    if (entry.state !== "emitted") continue;
    if (goalStatus && goalStatus(entry.goal_id) === null) {
      problems.push({ line: entry.line, text: entry.goal_id, expected: "an existing emitted goal" });
    }
    if (byGoal.has(entry.goal_id)) {
      problems.push({ line: entry.line, text: entry.goal_id, expected: `one slice per goal; line ${byGoal.get(entry.goal_id).line} already names ${entry.goal_id}` });
    } else byGoal.set(entry.goal_id, entry);
  }
  const goals = parsed.goals || [];
  if (entries.length) {
    for (const goalId of goals) {
      // A cancelled goal whose slice was emitted again is no longer named, and need not be.
      if (!byGoal.has(goalId) && goalStatus?.(goalId) !== "cancelled") {
        problems.push({ line: null, text: `> Goals: ${goalId}`, expected: `a \`> Slice <n>: emitted ${goalId}\` line for every goal the plan emitted` });
      }
    }
  }
  const items = workList.items;
  const rowCounts = new Map();
  for (const item of items) {
    if (item.slice === null || item.work_id) continue;
    rowCounts.set(item.slice, (rowCounts.get(item.slice) || 0) + 1);
  }
  const numbers = new Set([...rowCounts.keys(), ...bySlice.keys()]);
  if (!entries.length) goals.forEach((_, index) => numbers.add(index + 1));
  const slices = [...numbers].sort((left, right) => left - right).map((slice) => {
    const work_rows = rowCounts.get(slice) || 0;
    const entry = bySlice.get(slice);
    const legacyGoal = !entries.length && slice <= goals.length ? goals[slice - 1] : null;
    const goalId = entry?.state === "emitted" ? entry.goal_id : legacyGoal;
    if (goalId) {
      const cancelled = Boolean(entry?.cancelled) || goalStatus?.(goalId) === "cancelled";
      return cancelled
        ? { slice, state: "unemitted", cancelled_goal: goalId, work_rows, line: entry?.line ?? null }
        : { slice, state: "emitted", goal_id: goalId, work_rows, line: entry?.line ?? null };
    }
    if (entry) return { slice, state: entry.state, reason: entry.reason, ...(entry.undropped_by ? { undropped_by: entry.undropped_by, undropped_on: entry.undropped_on } : {}), work_rows, line: entry.line };
    return { slice, state: "unemitted", work_rows, line: null };
  });
  const contributes = planAlive(parsed) && (goals.length > 0 || explicit) && problems.length === 0;
  return { explicit, slices, problems, contributes };
}

/**
 * The element `gdd next`, `goal close`, `goal accept` and `gdd plans` report
 * for one plan: what it emitted, what is still pending (unemitted and
 * deferred, ascending) and what was dropped. `pending` is empty unless the
 * plan contributes.
 */
// governs: B-5e7c89e4, B-32eec546
export function sliceSummary(name, parsed, ledger) {
  const emitted = ledger.slices.filter((entry) => entry.state === "emitted").map((entry) => ({ slice: entry.slice, goal_id: entry.goal_id }));
  const pending = !ledger.contributes ? [] : ledger.slices
    .filter((entry) => entry.state === "unemitted" || entry.state === "deferred")
    .map((entry) => ({
      slice: entry.slice, state: entry.state,
      ...(entry.reason ? { reason: entry.reason } : {}),
      ...(entry.cancelled_goal ? { cancelled_goal: entry.cancelled_goal } : {}),
      work_rows: entry.work_rows,
    }));
  const dropped = ledger.slices.filter((entry) => entry.state === "dropped").map((entry) => ({ slice: entry.slice, reason: entry.reason }));
  return { plan: name, title: parsed.title, emitted, pending, dropped };
}

/**
 * The reminder sentence: `Plan <path> still has slices 2, 3 not emitted
 * (slice 3 deferred: <reason>)`. Null when nothing is pending.
 */
// governs: B-9027953f
export function sliceReminder(summary) {
  if (!summary.pending.length) return null;
  const numbers = summary.pending.map((entry) => entry.slice);
  const head = `Plan ${summary.plan} still has ${numbers.length === 1 ? "slice" : "slices"} ${numbers.join(", ")} not emitted`;
  const deferred = summary.pending.filter((entry) => entry.state === "deferred").map((entry) => `slice ${entry.slice} deferred: ${entry.reason}`);
  return deferred.length ? `${head} (${deferred.join("; ")})` : head;
}

/**
 * Write `> Slice <n>: <value>` into the callout block. The first write to a
 * plan with no `> Slice` line first records each goal already in `> Goals:`
 * as the slice it was emitted as, so the legacy reading never applies to it
 * again. An existing line for the slice is replaced where it stands; a new
 * one goes beside the other slice lines in slice order, or under
 * `> Goals:` (else `> Status:`) when it is the first.
 */
// governs: B-5e7c89e4
export function withSliceLine(text, parsed, slice, value) {
  let document = String(text);
  if (!sliceLines(document).entries.length) {
    (parsed.goals || []).forEach((goalId, index) => {
      if (index + 1 !== slice) document = placeSliceLine(document, index + 1, `emitted ${goalId}`);
    });
  }
  return placeSliceLine(document, slice, value);
}

/** A character no `> Slice` line may hold: a C0 or C1 control, DEL, or a Unicode line or paragraph separator. */
// governs: B-5e7c89e4
export const SLICE_LINE_CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

/** Replace slice n's line where it stands, or insert it in slice order. */
// governs: B-5e7c89e4, B-03eb1908
function placeSliceLine(text, slice, value) {
  // Every writer of a ledger line comes through here, so none can split one.
  if (SLICE_LINE_CONTROL.test(String(value))) fail("invalid_value", `a > Slice ${slice} line is one line of text; the value holds a line break or another control character`, { slice });
  const lines = String(text).split("\n");
  const line = `> Slice ${slice}: ${value}`;
  const spans = headerCallouts(lines);
  refuseDuplicateCallouts(spans);
  const present = spans.flatMap((span) => {
    const match = /^slice ([1-9]\d*)$/.exec(span.key);
    return match ? [{ ...span, slice: Number(match[1]) }] : [];
  });
  const same = present.find((entry) => entry.slice === slice);
  if (same) { editCalloutSpan(lines, same, line); return lines.join("\n"); }
  const before = present.filter((entry) => entry.slice < slice).at(-1);
  const after = present.find((entry) => entry.slice > slice);
  let at;
  if (before) at = before.end + 1;
  else if (after) at = after.start;
  else {
    if (!spans.some((span) => span.key === "status")) fail("not_a_plan", `the plan has no \`> Status:\` line to attach Slice ${slice}`);
    at = spans.at(-1).end + 1;
  }
  lines.splice(at, 0, `${line}${planLineEnding(text)}`);
  return lines.join("\n");
}

/* acceptance-criteria slice groups ------------------------------------------ */

/** The heading of the Specifications subsection slice contracts are read from. */
// governs: B-88a9367f
export const ACCEPTANCE_HEADING = "Acceptance criteria";

/** Is this heading the acceptance-criteria subsection's, in any spelling a reader sees as the same? */
// governs: B-88a9367f
function isAcceptanceHeading(title) {
  const bare = String(title).replace(/[*_`~]/g, "").replace(/[\s:.]+$/, "").trim();
  return bare.toLowerCase() === ACCEPTANCE_HEADING.toLowerCase();
}

/**
 * The `### Acceptance criteria` subsection read as slice groups, line by
 * line over a closed set of forms: a `**Slice <n>: <label>**` heading, one
 * one-line `Outcome: <text>`, blank lines, `Constraint: <fragment>` lines,
 * and numbered criteria `<k>. <text>`
 * with every indented line under one joined into it -- a continuation after
 * one space, a sub-bullet (`- `, `* ` or `<k>. ` after the indent) after
 * `; ` without its marker. Inner whitespace collapses to one space. Any other
 * line is a problem naming its 1-based line number; none is skipped.
 *
 * A `Constraint:` line says the slice owns the one linked-idea constraint its
 * fragment matches; the reader only records the fragment and its line, and
 * `plan emit` matches it against the idea.
 * Returns `{ present, groups: Map<n, {slice, label, outcome, success, constraints: [{fragment, line}], line}>, problems }`.
 */
// governs: B-88a9367f, B-4ef1f502
export function readSliceContracts(text) {
  const { found, start, body, problems: opened } = openSpecificationSubsection(text, isAcceptanceHeading);
  const { itemLines } = scanDocument(String(text).split(/\r?\n/));
  const problems = [...opened];
  const groups = new Map();
  if (!found.length) return { present: false, groups, problems };
  if (found.length > 1) problems.push({ line: found[1].index + 1, text: `### ${found[1].title}`, expected: `one \`### ${ACCEPTANCE_HEADING}\` subsection; this is the second` });
  const collapse = (value) => value.replace(/\s+/g, " ").trim();
  let group = null;
  let criterion = null;
  let continuedCriterion = false;
  body.forEach((raw, offset) => {
    const line = start + offset + 1;
    if (!raw.trim()) return;
    let match;
    if ((match = /^\*\*Slice ([1-9]\d*): (.+)\*\*$/.exec(raw.trimEnd()))) {
      const slice = Number(match[1]);
      criterion = null;
      continuedCriterion = false;
      if (!Number.isSafeInteger(slice)) {
        problems.push({ line, text: raw, expected: `a slice number at most ${Number.MAX_SAFE_INTEGER}` });
        group = null;
        return;
      }
      if (groups.has(slice)) {
        problems.push({ line, text: raw, expected: `one group per slice; line ${groups.get(slice).line} already opens slice ${slice}` });
        group = null;
        return;
      }
      group = { slice, label: collapse(match[2]), outcome: null, success: [], constraints: [], line };
      groups.set(slice, group);
      return;
    }
    if (!group) {
      problems.push({ line, text: raw, expected: "a `**Slice <n>: <label>**` group heading before any other line" });
      return;
    }
    if ((match = /^Outcome: (.*)$/.exec(raw))) {
      criterion = null;
      continuedCriterion = false;
      if (group.outcome !== null) { problems.push({ line, text: raw, expected: "one `Outcome:` line per group" }); return; }
      if (!match[1].trim()) { problems.push({ line, text: raw, expected: "`Outcome: <text>` with the outcome on the same line" }); return; }
      group.outcome = collapse(match[1]);
      return;
    }
    if ((match = /^Constraint: (.*)$/.exec(raw))) {
      criterion = null;
      continuedCriterion = false;
      if (!match[1].trim()) { problems.push({ line, text: raw, expected: "`Constraint: <fragment>` with the fragment on the same line" }); return; }
      group.constraints.push({ fragment: match[1].trim(), line });
      return;
    }
    if ((match = /^(\d+)\. (.*)$/.exec(raw))) {
      if (!match[2].trim()) { criterion = null; problems.push({ line, text: raw, expected: "`<k>. <text>` with the criterion on the same line" }); return; }
      criterion = { text: collapse(match[2]) };
      continuedCriterion = false;
      group.success.push(criterion);
      return;
    }
    if (criterion && itemLines.has(line - 1)) {
      const inner = raw.trim();
      const bullet = /^(?:[-*]|\d+\.)\s+(.*)$/.exec(inner);
      criterion.text = bullet ? `${criterion.text}; ${collapse(bullet[1])}` : `${criterion.text} ${collapse(inner)}`;
      continuedCriterion = true;
      return;
    }
    // governs: B-de320a62
    if (criterion && continuedCriterion && /^ {0,3}(?:---|===)[ \t]*$/.test(raw)) {
      criterion.text += ` ${raw.trim()}`;
      continuedCriterion = false;
      return;
    }
    continuedCriterion = false;
    problems.push({ line, text: raw, expected: "a blank line, `**Slice <n>: <label>**`, one `Outcome: <text>` line, a `Constraint: <fragment>` line, a numbered criterion `<k>. <text>`, or a line indented under a criterion" });
  });
  for (const entry of groups.values()) entry.success = entry.success.map((item) => item.text);
  return { present: true, groups, problems };
}

/** Append a continuation line or sub-bullet into an active non-stream criterion entry. */
// governs: B-68498174
function appendCriterionContinuation(current, text) {
  const inner = text.trim();
  if (!inner) return;
  const bullet = /^(?:[-*+]|\d+[.)])\s+(.*)$/.exec(inner);
  const joined = (bullet ? bullet[1] : inner).replace(/\s+/g, " ").trim();
  if (joined) current.text = bullet ? `${current.text}; ${joined}` : `${current.text} ${joined}`;
}

/**
 * Pop open list levels and reset active state for visible text whose comment
 * block opened earlier or on an unindented non-list line after a blank line.
 */
// governs: B-68498174
function applyInlineCommentContinuation(itemColumns, step, blankBefore, current) {
  if (blankBefore) {
    while (itemColumns.length && step.column < itemColumns.at(-1).content) itemColumns.pop();
    if (!itemColumns.length) return null;
  }
  if (current) appendCriterionContinuation(current, step.visible);
  return current;
}

/**
 * Pop closed list levels and push a new item level when a non-lazy visible line
 * unindents or opens a bullet marker at `column`.
 */
// governs: B-68498174
function updateCriterionColumns(itemColumns, column, bulletMatch) {
  while (itemColumns.length && column < itemColumns.at(-1).content) itemColumns.pop();
  if (!bulletMatch) return;
  while (itemColumns.length && column <= itemColumns.at(-1).marker) itemColumns.pop();
  itemColumns.push({ marker: column, content: bulletMatch[0].length - bulletMatch[2].length });
}

/**
 * Consume one `visibleScanner` step for `readAcceptanceCriteriaLines`, tracking
 * list nesting, lazy continuations, inline comment tails, and top-level criteria items.
 */
// governs: B-68498174
function readCriterionStep(state, step) {
  if (step.kind === "blank" || (step.kind === "fence" && step.opens) || step.kind === "sample") {
    state.paragraph = false;
    if (step.kind === "blank") state.blankBefore = true;
    return;
  }
  if (step.kind !== "text") return;
  if (!step.block) {
    state.current = applyInlineCommentContinuation(state.itemColumns, step, state.blankBefore, state.current);
    state.paragraph = true;
    state.blankBefore = false;
    return;
  }
  const bulletMatch = BULLET_LINE.exec(step.visible);
  const lazy = state.itemColumns.length > 0 && state.paragraph && !state.blankBefore
    && !bulletMatch && !ATX_HEADING.test(step.visible);
  if (!lazy) updateCriterionColumns(state.itemColumns, step.column, bulletMatch);
  state.blankBefore = false;
  state.paragraph = true;
  if (!lazy && !state.itemColumns.length) { state.current = null; return; }
  const textPart = (bulletMatch ? bulletMatch[2] : step.visible).replace(/\s+/g, " ").trim();
  if (!textPart) return;
  if (bulletMatch && (!state.current || state.itemColumns.length === 1)) {
    state.current = { indent: step.column, text: textPart };
    state.items.push(state.current);
  } else if (state.current) {
    appendCriterionContinuation(state.current, step.visible);
  }
}

/**
 * Read numbered and bulleted criteria lines from a non-stream `### Acceptance criteria`
 * subsection using a single list-aware `visibleScanner` pass so inline/multi-line
 * HTML comments, 4-space fenced blocks inside items, and code samples stay aligned.
 */
// governs: B-68498174
export function readAcceptanceCriteriaLines(text) {
  const { lines, found, heading, body } = openSpecificationSubsection(text, isAcceptanceHeading);
  if (!found.length) return [];
  const headingState = { open: false };
  cutComments(lines[heading.index], headingState);
  const scan = visibleScanner({ commentOpen: headingState.open, lines: body });
  const state = { items: [], itemColumns: [], current: null, paragraph: false, blankBefore: false };
  for (const source of body) {
    const activeLimit = state.itemColumns.length ? state.itemColumns.at(-1).content + INDENTED_CODE : INDENTED_CODE;
    readCriterionStep(state, scan.step(source, { limit: activeLimit, paragraph: state.paragraph, listed: state.itemColumns.length > 0 && !state.blankBefore }));
  }
  const open = scan.finish();
  if (open.pending) readCriterionStep(state, open.pending);
  return state.items.map((item) => item.text);
}

/** How a plan is named in output: the workspace-relative path of its file. */
// governs: none
export const PLANS_DIR = ".gdd/plans";

/** Where a requested plan name lands: the plans root, and the first existing candidate, absolute, or nothing. */
// governs: B-7bbc8bd5
export function locatePlan(context, requested) {
  const root = resolve(paths.plansRoot(context.workspace));
  const candidates = [
    join(root, requested),
    join(root, `${requested}.md`),
    resolve(context.workspace, requested),
  ];
  const found = candidates.find((path) => existsSync(path));
  return { root, found: found ? resolve(found) : null };
}

// governs: B-7bbc8bd5, B-c27a79f0, B-e5cfcea3
export function resolvePlanAt(context, requested) {
  const { root, found: resolved } = locatePlan(context, requested);
  if (!resolved) fail("unknown_plan", `no such plan: ${requested}`, { plan: requested, plans_root: root });
  if (!withinRoot(root, resolved)) {
    fail("plan_outside_root", `a plan must live under ${PLANS_DIR}`, { plan: requested, plans_root: root });
  }
  const name = posixRelative(context.workspace, resolved);
  let text;
  try { text = readText(resolved); }
  catch (error) {
    const code = fsErrorCode(error);
    if (!code) throw error;
    fail("plan_unreadable", `${name} cannot be read as a plan document (${code})`, { plan: name, code });
  }
  return { path: resolved, name, text };
}
