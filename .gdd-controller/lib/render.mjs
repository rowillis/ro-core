// Process designer: Rodney Willis
// Human-readable projections of canonical state.
//
// `goal.json`, `graph.json`, and `idea.json` are written for machines: exact,
// schema-checked, and tedious to read. These functions project the same content
// into markdown beside it, so a person can read a goal without parsing one.
//
// A projection is not a second source of truth. It adds nothing, decides
// nothing, and is rewritten from the snapshots on every state change. Anything
// derived here — which work covers a criterion, which finding blocks it — is
// derived from the stored graph and labelled as such, never invented. Nothing
// reads these files back.
// governs: none
import { compareInstants, compareTimestamps, readTimestamp } from "./timestamp.mjs";
import { RULE } from "./plans.mjs";
import { recordedOutOfEnvelopeNotes } from "./envelope.mjs";
import { reviewCommands } from "./outcomes.mjs";
// governs: none
import { literal, description, references, referenceRecords, decisionExplanation, supportedRecommendation, PLAN_FILE_ID } from "./presentation.mjs";
// governs: none
import { ideaTags } from "./audit.mjs";

// governs: none
const NONE = "_None recorded._";

/** A markdown table cell cannot hold a pipe or a line break. */
// governs: none
function cell(value) {
  if (value === null || value === undefined || value === "") return "—";
  return String(value).replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " ");
}

/** Recorded cells are literal; generated breaks and pipe entities survive table layout. */
// governs: B-1d2d9ff1
function recordedCell(value) {
  if (value === null || value === undefined || value === "") return "—";
  return literal(value).replace(/\\\|/g, "&#124;").replace(/\n/g, "<br>");
}

// governs: none
function list(values, empty = NONE) {
  if (!values || !values.length) return empty;
  return values.map((value) => `- ${literal(value)}`).join("\n");
}

// governs: none
function table(headers, rows, empty = NONE) {
  if (!rows.length) return empty;
  return [
    `| ${headers.join(" | ")} |`,
    `| ${headers.map(() => "---").join(" | ")} |`,
    ...rows.map((row) => `| ${row.map(cell).join(" | ")} |`),
  ].join("\n");
}

// governs: none
function day(timestamp) {
  return String(timestamp || "").slice(0, 10);
}

// governs: none
function section(title, body) {
  return `## ${title}\n\n${body}\n`;
}

// governs: none
function document(title, meta, sections) {
  return `${title}\n${RULE}\n\n${meta.join("\n")}\n\n${sections.join("\n")}\n---\n`;
}

/** Short labels never replace the later lines of an item's own recorded body. */
// governs: B-1d2d9ff1
function multilineRecordedBodies(records, ref) {
  const bodies = new Map();
  for (const { item } of records) {
    const body = description(item, true);
    if (body && /[\r\n]/.test(body)) bodies.set(item.id, body);
  }
  return bodies.size ? section("Recorded item bodies", [...bodies].map(([id, body]) => `**${ref(id)}**\n\n${literal(body)}`).join("\n\n")) : null;
}

/* goals ------------------------------------------------------------------ */

// governs: none
const FINDING_OPEN = ["pending", "active", "blocked"];

/** Edge lookups, so each section reads the graph the same way. */
// governs: none
function relations(graph) {
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const edges = graph.edges || [];
  return {
    nodes,
    node: (id) => nodes.get(id),
    ofType: (type) => graph.nodes.filter((node) => node.type === type),
    sources: (relation, target) => edges.filter((edge) => edge.relation === relation && edge.target === target).map((edge) => edge.source),
    targets: (relation, source) => edges.filter((edge) => edge.relation === relation && edge.source === source).map((edge) => edge.target),
  };
}

/** Evidence recorded against a node, by the subject it was fingerprinted on. */
// governs: none
function evidenceFor(graph, subjectIds) {
  return graph.nodes.filter((node) => node.type === "evidence" && subjectIds.includes(node.attributes?.subject_id));
}

// governs: B-1d2d9ff1
function evidenceLabel(node, ref) {
  const verdict = node.attributes?.verdict || "unknown";
  return node.attributes?.admissible === false ? `${ref(node.id)} (${verdict}, inadmissible)` : `${ref(node.id)} (${verdict})`;
}

// governs: B-1d2d9ff1
function goalMeta(goal, graph, ref) {
  const graphRelations = relations(graph);
  const blocking = graphRelations.ofType("finding")
    .filter((node) => node.attributes?.blocking && FINDING_OPEN.includes(node.status))
    .map((node) => node.id);
  const awaiting = graphRelations.ofType("decision").filter((node) => node.status === "pending").map((node) => node.id);
  return [
    `> Status: ${goal.status}`,
    `> Risk: ${goal.risk.level}`,
    `> Branch: \`${goal.branch}\``,
    `> Created: ${day(goal.created_at)} · Updated: ${day(goal.updated_at)}`,
    ...(goal.origin ? [`> Origin: ${goal.origin.idea_id ? ref(goal.origin.idea_id) : PLAN_FILE_ID.test(goal.origin.plan || "") ? ref(goal.origin.plan) : literal(goal.origin.plan || "unrecorded")}`] : []),
    ...(goal.legacy ? [`> Imported from: ${literal(goal.legacy.source)}`] : []),
    ...(blocking.length ? [`> Blocked by: ${blocking.map(ref).join(", ")}`] : []),
    ...(awaiting.length ? [`> Awaiting a decision: ${awaiting.map(ref).join(", ")}`] : []),
  ];
}

// governs: B-1d2d9ff1
function criteriaSection(goal, graph, ref) {
  const graphRelations = relations(graph);
  const rows = goal.success.map((criterion) => {
    const node = graphRelations.node(criterion.id);
    const covering = graphRelations.sources("satisfies", criterion.id);
    const evidence = evidenceFor(graph, [criterion.id, ...covering]).map(node => evidenceLabel(node, ref));
    return [ref(criterion.id), node?.status || "—", covering.map(ref).join(", "), evidence.join(", ")];
  });
  const blocked = goal.success
    .map((criterion) => [criterion.id, graphRelations.targets("blocked_by", criterion.id)])
    .filter(([, blockers]) => blockers.length)
    .map(([id, blockers]) => `${ref(id)} is blocked by ${blockers.map(ref).join(", ")}.`);
  const body = [table(["Criterion", "Status", "Covered by", "Evidence"], rows), ...goal.success.map(item => `**${ref(item.id)}**\n\n${literal(item.statement)}`)].join("\n\n");
  return section("Success criteria", blocked.length ? `${body}\n\n${blocked.join("\n")}` : body);
}

// governs: none
function scopeSection(goal) {
  const { in: inside, out } = goal.scope;
  if (!inside.length && !out.length) return section("Scope", "_Nothing recorded in or out of scope._");
  return section("Scope", `**In**\n\n${list(inside)}\n\n**Out**\n\n${list(out)}`);
}

/**
 * What the catalog already says about the code this goal is touching, and what
 * the goal has done about each entry. Omitted rather than printed empty: a goal
 * that has recorded no changed path and declared no scope has nothing to show,
 * and an empty table would read as "nothing governs this".
 */
// governs: B-0213321a, B-11c2cd37, B-501953cd, B-67c7817e
// governs: B-1d2d9ff1
function governingSection(governing, unreadable, grain, ref) {
  const body = [];
  if (governing.length || unreadable.length) {
    const rows = table(["Behavior", "Matched path", "Disposition"],
      governing.map((row) => [ref(row.behavior_id), recordedCell(row.matched_path),
        row.via_outcome ? `${row.disposition} (${ref(row.via_outcome)})` : row.disposition]));
    if (!unreadable.length) {
      body.push(rows);
    } else {
      /**
       * A record the catalog holds and could not be read is named here rather than
       * silently missing from the table above: the table is the whole answer to
       * "what governs this code", and a file that will not parse might have been a
       * row in it. The list is deliberately not itself a refusal — see
       * `governingBehaviors` — so the note has to carry the doubt instead.
       */
      const note = `_This list may be incomplete: ${unreadable.length === 1 ? "a behavior record" : `${unreadable.length} behavior records`} could not be read — `
        + `${unreadable.map((row) => `\`${row.path}\``).join(", ")}. `
        + `Repair the file(s); \`gdd audit\` reports the same problem._`;
      body.push(governing.length ? `${rows}\n\n${note}` : note);
    }
  }
  // A navigation label cannot replace the catalog's complete recorded rule.
  for (const row of governing) {
    if (typeof row.statement === "string" && row.statement.trim()) {
      body.push(`**${ref(row.behavior_id)}**\n\n${literal(row.statement)}`);
    }
  }
  const rendered = grainSection(grain);
  if (rendered) body.push(rendered);
  if (!body.length) return null;
  return section("Governing behaviors", body.join("\n\n"));
}

/**
 * S6's Grain table: one row per path the closing goal recorded as changed,
 * naming whether `goal close` narrowed the question onto specific
 * declarations or reasoned about the whole file, and how many behaviors that
 * left in play. Read from the `goal.satisfied` event, the same way the
 * waivers in the table above already are — see `grainRows`.
 */
// governs: B-501953cd, B-1d2d9ff1
function grainSection(grain) {
  if (!grain || !grain.length) return null;
  const rows = grain.map((row) => [
    recordedCell(row.path),
    row.grain === "declaration" ? "narrowed" : "per-file",
    recordedCell(row.reason),
    row.grain === "declaration" ? String((row.affected || []).length) : "—",
    `${row.per_file} → ${row.asked}`,
  ]);
  return `**Grain**\n\n${table(["Path", "Grain", "Reason", "Affected", "Per-file → Asked"], rows)}`;
}

// governs: B-80fe525c
// governs: B-1d2d9ff1
function authoritySection(goal, ref) {
  const { authority } = goal;
  const answers = table(["Question", "Answer"], [
    ["Autonomous repairs", authority.autonomous_repairs ? "yes" : "no"],
    ["Scope change", authority.scope_change],
  ]);
  if (!authority.preauthorized_actions.length) {
    return section("Authority", `${answers}\n\nNo action is pre-authorized.`);
  }
  const grants = authority.preauthorized_actions.map((grant) => {
    if (!grant || typeof grant !== "object" || !Array.isArray(grant.limits)) {
      return `_malformed pre-authorization entry — run \`gdd goal repair-authority\`._`;
    }
    const state = grant.revoked_at ? `revoked ${day(grant.revoked_at)}` : "active";
    const lines = [
      `**${ref(grant.id)}** · ${literal(grant.environment)} · ${state}`,
      "",
      `- Limits: ${literal(grant.limits.join("; "))}`,
      `- Recovery: ${literal(grant.recovery)}`,
      `- Observability: ${literal(grant.observability)}`,
      `- Granted by ${literal(grant.granted_by)} on ${day(grant.granted_at)}.`,
    ];
    if (grant.revoked_at) {
      lines.push(`- Revoked by ${literal(grant.revoked_by || "unrecorded")} on ${day(grant.revoked_at)}: ${literal(grant.revocation_reason || "no reason recorded")}.`);
    }
    return lines.join("\n");
  });
  return section("Authority", `${answers}\n\n### Pre-authorized actions\n\n${grants.join("\n\n")}`);
}

/** The goal's required tests with their status, reason and cited run; registry.json stays authoritative. */
// governs: B-e7ec0f67
function requiredTestsSection(tests) {
  if (!tests) return null;
  if (tests.state === "unreadable") return section("Required tests", `The test registry cannot be read: ${literal(tests.reason)}`);
  const { initial_selection: selection } = tests;
  const heading = `${tests.entries} required: ${tests.pass} passed (${tests.exit_only} by exit code only), ${tests.pending} pending, ${tests.fail} failed. Revision ${tests.revision}, digest \`${tests.digest}\`. Authoritative record: \`registry.json\`.`;
  const reason = selection.reason ? `\n\nInitial selection (${selection.kind}): ${literal(selection.reason)}` : "";
  const rows = tests.rows.map((row) => [row.test, row.status, row.source, row.last_cause, row.reason ?? "—", row.run_id ?? "—"].map(recordedCell));
  const more = tests.omitted ? `\n\n${tests.omitted} more in \`registry.json\`.` : "";
  return section("Required tests", `${heading}${reason}\n\n${table(["Test", "Status", "Source", "Last cause", "Reason", "Run"], rows)}${more}`);
}

// governs: B-1d2d9ff1
function workSection(graph, ref) {
  const graphRelations = relations(graph);
  const work = graphRelations.ofType("work_item");
  const rows = work.map((node) => [
    ref(node.id), node.attributes?.kind, node.attributes?.priority, node.status,
    graphRelations.targets("satisfies", node.id).map(ref).join(", "),
    graphRelations.targets("depends_on", node.id).map(ref).join(", "),
  ]);
  const notes = work.flatMap((node) => {
    const blockers = graphRelations.targets("blocked_by", node.id);
    const retries = node.attributes?.retry_count || 0;
    return [
      ...(blockers.length ? [`${ref(node.id)} is blocked by ${blockers.map(ref).join(", ")}.`] : []),
      ...(retries ? [`${ref(node.id)} has been retried ${retries} of ${node.attributes?.retry_limit ?? "?"} times.`] : []),
    ];
  });
  const body = table(["Work item", "Kind", "Priority", "Status", "Satisfies", "Depends on"], rows);
  return section("Work", notes.length ? `${body}\n\n${notes.join("\n")}` : body);
}

/** Mermaid identifiers are alphanumeric; labels cannot hold quotes or brackets. */
// governs: none
function mermaidId(id) {
  return id.replace(/[^A-Za-z0-9]/g, "_");
}

// governs: B-1d2d9ff1
function mermaidLabel(node, ref) {
  // Numeric entities keep recorded labels literal in Mermaid quoted labels.
  return ref(node.id).replace(/&amp;/g, "&").replace(/\\([\\`*_\[\]{}|#~])/g, "$1")
    .replace(/[&"<>{}\[\]|\x60\\\r\n]/g, character => "&#" + character.codePointAt(0) + ";");
}

// governs: none
const DIAGRAM_TYPES = ["success_criterion", "work_item", "evidence", "finding"];
// governs: none
const DIAGRAM_RELATIONS = ["satisfies", "depends_on", "verifies", "blocked_by", "implements", "tested_by", "reviewed_by", "supersedes", "invalidated_by"];

/** The edges the diagram can draw: both ends drawn, and a relation it depicts. */
// governs: none
function drawnEdges(graph) {
  const ids = new Set(graph.nodes.filter((node) => DIAGRAM_TYPES.includes(node.type)).map((node) => node.id));
  const hasWork = graph.nodes.some((node) => node.type === "work_item");
  if (!hasWork) return [];
  return graph.edges.filter((edge) => DIAGRAM_RELATIONS.includes(edge.relation) && ids.has(edge.source) && ids.has(edge.target));
}

// governs: B-1d2d9ff1
function diagramSection(graph, ref) {
  const edges = drawnEdges(graph);
  if (!edges.length) return null;
  const shown = new Set(edges.flatMap((edge) => [edge.source, edge.target]));
  const lines = graph.nodes.filter((node) => shown.has(node.id)).map((node) => `  ${mermaidId(node.id)}["${mermaidLabel(node, ref)}"]`);
  for (const edge of edges) {
    const arrow = edge.relation === "depends_on" ? "-.->" : "-->";
    lines.push(`  ${mermaidId(edge.source)} ${arrow}|${edge.relation.replace(/_/g, " ")}| ${mermaidId(edge.target)}`);
  }
  return section("Work graph", ["```mermaid", "flowchart LR", ...lines, "```"].join("\n"));
}

/** The first 80 characters of a summary, marked when that cut anything off. */
// governs: B-a9e35681
function brief(summary) {
  const text = String(summary || "no summary recorded");
  return text.length > 80 ? `${text.slice(0, 80)}…` : text;
}

/**
 * The evidence nodes goal.md prints in full: per subject, the latest
 * admissible passing node — the one the completion audit currently counts —
 * and every node ruled inadmissible, so "Ruled inadmissible: reason" is never
 * folded away — including one `invalidate` later superseded, since the ruling
 * and its reason are still on the node. A ruling is told by its stored
 * inadmissible_reason: `invalidate` also clears admissible on the closure it
 * retires but records no reason, and that node is history, printing as one
 * line like every other node not named here.
 */
// governs: B-a9e35681
function evidenceInFull(evidence) {
  const latest = new Map();
  for (const node of evidence) {
    const attributes = node.attributes || {};
    if (attributes.verdict !== "pass" || attributes.admissible === false) continue;
    const current = latest.get(attributes.subject_id);
    if (!current || String(node.created_at) >= String(current.created_at)) latest.set(attributes.subject_id, node);
  }
  return new Set([
    ...[...latest.values()].map((node) => node.id),
    ...evidence.filter((node) => node.attributes?.admissible === false && node.attributes?.inadmissible_reason !== undefined).map((node) => node.id),
  ]);
}

/** Code spans normalize newlines; blocks preserve multiline command separators. */
// governs: B-1d2d9ff1, B-1837b76e
function evidenceReference(value) {
  const text = String(value);
  const longest = (text.match(/`+/g) || []).reduce((length, run) => Math.max(length, run.length), 0);
  if (/[\r\n]/.test(text) || /^ *$/.test(text)) {
    const fence = "`".repeat(Math.max(3, longest + 1));
    return `\n\n${fence}text\n${text}\n${fence}\n\n`;
  }
  const delimiter = "`".repeat(longest + 1);
  const padding = /^[` ]|[` ]$/.test(text) ? " " : "";
  return `${delimiter}${padding}${text}${padding}${delimiter}`;
}

// governs: B-34e19c34, B-a9e35681
// governs: B-1d2d9ff1, B-1837b76e
function evidenceSection(graph, ref) {
  const evidence = relations(graph).ofType("evidence");
  const rows = evidence.map((node) => [
    ref(node.id), ref(node.attributes?.subject_id), node.attributes?.kind,
    node.attributes?.verdict === "pass" ? "**pass**" : `**${node.attributes?.verdict}**`,
    day(node.created_at), node.attributes?.admissible === false ? "no" : "yes",
  ]);
  const inFull = evidenceInFull(evidence);
  const details = evidence.map((node) => {
    const attributes = node.attributes || {};
    if (!inFull.has(node.id)) return `**${literal(brief(attributes.summary))} (${node.id})** — ${attributes.verdict || "unknown"} ${day(node.created_at)}`;
    const lines = [`**${ref(node.id)}** — ${literal(attributes.summary || "no summary recorded")}`];
    if (attributes.references?.length) lines.push(`References: ${attributes.references.map(evidenceReference).join(", ")}.`);
    if (attributes.fingerprint) {
      lines.push(`Fingerprint \`${attributes.fingerprint.slice(0, 8)}…${attributes.fingerprint.slice(-6)}\`, taken when the evidence was recorded; it stops counting if ${ref(attributes.subject_id)} changes.`);
    }
    if (attributes.admissible === false) lines.push(`Ruled inadmissible: ${literal(attributes.inadmissible_reason || "no reason recorded")}.`);
    return lines.join("\n");
  });
  const body = table(["Evidence", "Subject", "Kind", "Verdict", "Recorded", "Admissible"], rows);
  return section("Evidence", details.length ? `${body}\n\n${details.join("\n\n")}` : body);
}

/**
 * The goal's delta on the repository operating envelope, when it has one:
 * each narrowed, widened or removed entry and who approved the delta. Absent
 * on a goal judged inside the repository envelope unchanged.
 */
// governs: B-3968c610
// governs: B-1d2d9ff1
function goalEnvelopeSection(goal, ref) {
  const envelope = goal.envelope;
  if (!envelope) return null;
  const rows = [
    ...(envelope.narrow || []).map((entry) => ["narrow", ref(entry.id), entry.area]),
    ...(envelope.widen || []).map((entry) => ["widen", ref(entry.id), entry.area]),
    ...(envelope.remove || []).map((id) => ["remove", ref(id), "—"]),
  ];
  return section("Operating envelope", `${table(["Change", "Entry", "Area"], rows)}\n\nApproved by ${literal(envelope.approved_by)}${envelope.approved_at ? ` on ${day(envelope.approved_at)}` : ""}.`);
}

/**
 * What certification reviewers reported only outside the operating envelope,
 * per round (the evidence each came with), for a person to read. Nothing
 * blocks on these: from any one a person may widen an envelope or capture an
 * idea. Absent when no round reported any.
 */
// governs: B-81af7f1c
// governs: B-1d2d9ff1
function outOfEnvelopeSection(graph, ref) {
  const notes = recordedOutOfEnvelopeNotes(graph);
  if (!notes.length) return null;
  const rows = notes.map((note) => [ref(note.evidence_id), ref(note.subject_id), day(note.recorded_at), note.entry_id ? ref(note.entry_id) : "—", recordedCell(note.text)]);
  return section(`Out-of-envelope notes (${notes.length})`, table(["Evidence", "Subject", "Recorded", "Entry", "Note"], rows));
}

/**
 * The notes certification reviewers listed under `Notes (non-blocking)`,
 * per round (the evidence each came with), oldest first. Absent when none.
 */
// governs: B-2509674a
// governs: B-1d2d9ff1
function reviewerNotesSection(graph, ref) {
  const rows = graph.nodes
    .filter((node) => node.type === "evidence" && Array.isArray(node.attributes?.notes))
    .sort((left, right) => compareInstants(left.created_at, right.created_at) ?? compareTimestamps(left.created_at, right.created_at))
    .flatMap((node) => node.attributes.notes.map((note) => [ref(node.id), ref(node.attributes.subject_id), day(node.created_at), recordedCell(note)]));
  if (!rows.length) return null;
  return section(`Reviewer notes (${rows.length})`, table(["Evidence", "Subject", "Recorded", "Note"], rows));
}

// governs: B-a9e35681
// governs: B-1d2d9ff1
function findingsSection(graph, ref) {
  const findings = relations(graph).ofType("finding");
  const rows = findings.map((node) => [
    ref(node.id), node.attributes?.classification, node.attributes?.blocking ? "yes" : "no", node.status,
    ref(node.attributes?.subject_id), (node.attributes?.affected_node_ids || []).map(ref).join(", "),
  ]);
  const details = findings.map((node) => {
    const attributes = node.attributes || {};
    // A closed finding is history: its status moved updated_at, so that is the
    // day it was resolved or waived.
    if (["resolved", "waived"].includes(node.status)) return `**${literal(brief(attributes.summary || node.title))} (${node.id})** — ${node.status} ${day(node.updated_at)}`;
    const lines = [`**${ref(node.id)}** — ${literal(attributes.summary || node.title)}. Raised ${day(node.created_at)}.`];
    if (attributes.resolution) lines.push(`Resolved: ${literal(attributes.resolution)}.`);
    if (attributes.waiver_decision_id) lines.push(`Waived under ${ref(attributes.waiver_decision_id)}.`);
    return lines.join("\n");
  });
  const body = table(["Finding", "Classification", "Blocking", "Status", "Subject", "Affects"], rows);
  return section("Findings", details.length ? `${body}\n\n${details.join("\n\n")}` : body);
}

// governs: B-e9f7a55d
// governs: B-1d2d9ff1
// governs: B-780a72d0
function decisionsSection(graph, ref) {
  const decisions = relations(graph).ofType("decision");
  const rows = decisions.map((node) => [ref(node.id), node.attributes?.trigger, node.status]);
  const details = decisions.map((node) => {
    const attributes = node.attributes || {};
    const lines = [decisionExplanation(node, { id: graph.goal_id }, ".gdd/goals/" + graph.goal_id + "/graph.json", ref), ""];
    if (attributes.options?.length) lines.push(`- Options: ${literal(attributes.options.join("; "))}`);
    if (attributes.ignore_disagreement) {
      const dispute = attributes.ignore_disagreement;
      lines.push(`- Finding: ${ref(dispute.finding_id)}; subject: ${ref(dispute.subject_id)}`);
      lines.push(`- Coder: ${literal(dispute.coder.rationale)}`, `- Coder evidence: ${literal(String(JSON.stringify(dispute.coder.evidence)))}`);
      lines.push(`- Certifier: ${literal(dispute.certifier.rationale)}`, `- Independent bars and evidence: ${literal(String(JSON.stringify(dispute.certifier)))}`);
      if (attributes.repair_work_id) lines.push(`- Required repair: ${ref(attributes.repair_work_id)}`);
    }
    const recommended = supportedRecommendation(attributes);
    if (recommended) lines.push(`- Recommended: ${literal(recommended.choice)} — ${literal(recommended.reason)}`);
    else if (attributes.recommendation) lines.push(`- Recorded recommendation (unsupported, not advice): ${literal(attributes.recommendation)}`);
    if (attributes.agent_resolution) {
      lines.push(`- Agent chose **${literal(attributes.agent_resolution.selected)}**: ${literal(attributes.agent_resolution.rationale)}`, `- Independent assessment: ${ref(attributes.agent_resolution.assessment)}; proposal: ${ref(attributes.agent_resolution.proposal_id)}`, `- Rejected alternatives: ${literal(String(JSON.stringify(attributes.agent_resolution.rejected)))}`);
    } else if (attributes.choice) {
      lines.push(`- Chose **${literal(attributes.choice)}**`);
      if (attributes.rationale) lines.push(`- Because: ${literal(attributes.rationale)}`);
      lines.push(`- Answered by ${literal(attributes.answered_by || "unrecorded")} on ${day(attributes.answered_at)}.`);
    } else {
      lines.push("- Awaiting an answer.");
    }
    return lines.join("\n");
  });
  const body = table(["Decision", "Trigger", "Status"], rows);
  return section("Decisions", details.length ? `${body}\n\n${details.join("\n\n")}` : body);
}

// governs: none
const RENDERED_TYPES = ["goal", "success_criterion", "constraint", "work_item", "evidence", "finding", "decision"];

/** Anything `node add` put in the graph that no section above accounts for. */
// governs: B-1d2d9ff1
function otherNodesSection(graph, ref) {
  const others = graph.nodes.filter((node) => !RENDERED_TYPES.includes(node.type));
  if (!others.length) return null;
  return section("Other graph nodes", table(
    ["Item", "Type", "Status"],
    others.map((node) => [ref(node.id), node.type, node.status]),
  ));
}

/**
 * Every edge the document has not already stated: not drawn in the diagram, and
 * not the `derived_from` edge that every criterion and constraint has to the
 * goal. Usually empty; it exists so an unusual edge cannot go unmentioned.
 */
// governs: B-1d2d9ff1
function relationshipsSection(graph, ref) {
  const drawn = new Set(drawnEdges(graph).map((edge) => `${edge.source}|${edge.relation}|${edge.target}`));
  const grouped = new Map();
  for (const edge of graph.edges) {
    if (edge.relation === "derived_from" && edge.target === graph.goal_id) continue;
    if (drawn.has(`${edge.source}|${edge.relation}|${edge.target}`)) continue;
    if (!grouped.has(edge.relation)) grouped.set(edge.relation, []);
    grouped.get(edge.relation).push(`${ref(edge.source)} → ${ref(edge.target)}`);
  }
  if (!grouped.size) return null;
  const lines = [...grouped.entries()].map(([relation, pairs]) => `- \`${relation}\` — ${pairs.join("; ")}`);
  return section("Other relationships", lines.join("\n"));
}

/**
 * What the goal is for, in outcome terms, above its criteria: each outcome
 * the goal names or proposed, proposed ones first -- statement, area, status,
 * whether the goal delivered or changed it, and the behaviors supporting it
 * the goal established, amended or preserved -- then, when any proposal is
 * still waiting, the exact commands a person runs to confirm, restate or
 * reject it before `goal accept`. A technical goal shows its reason. A goal
 * from before outcomes existed has no section.
 */
// governs: B-da91c53b, B-3723384b
// governs: B-1d2d9ff1
export function outcomesSection(report, ref) {
  if (!report) return null;
  if (report.technical) return section("Outcomes", `Technical — ${literal(report.technical)}`);
  const rows = report.outcomes.map((row) => [
    ref(row.id), ref(row.area_id), row.status, row.relation,
    row.goal_behaviors.map((item) => `${ref(item.behavior_id)} (${item.how})`).join(", "),
  ]);
  const body = [table(["Outcome", "Area", "Status", "Delivered or changed", "Supporting behaviors this goal wrote or kept"], rows), ...report.outcomes.map(row => `**${ref(row.id)}**\n\n${literal(row.statement)}`)];
  if (report.awaiting_review.length) {
    body.push("### Awaiting your review", "",
      "Each proposed outcome is a person's to confirm, restate or reject before `goal accept`:", "");
    for (const id of report.awaiting_review) {
      const row = report.outcomes.find((item) => item.id === id);
      const commands = reviewCommands(id);
      body.push(`- **${ref(id)}**`, `  - confirm: \`${commands.confirm}\``,
        `  - restate: \`${commands.restate}\``, `  - reject: \`${commands.reject}\``);
    }
  }
  if (report.unreadable_outcomes?.length) {
    body.push("", `_Outcome records that could not be read: ${report.unreadable_outcomes.map((item) => `\`${item.path}\``).join(", ")}._`);
  }
  return section("Outcomes", body.join("\n"));
}

/**
 * `defectiveBehaviors` is the set of behavior IDs this goal preserves that now
 * carry a reported defect. It is passed in rather than read here, so rendering
 * stays a pure function of the state it is given.
 */
// governs: B-0213321a, B-11c2cd37, B-501953cd, B-3968c610, B-81af7f1c, B-67003c84, B-2509674a, B-df3289b9, B-3723384b
// governs: B-1d2d9ff1
export function renderGoal(goal, graph, { defectiveBehaviors = new Set(), governing = [], unreadable = [], grain = [], beforeYouAccept = null, catalogChanged = [], outcomes = null, reference = null, tests = null } = {}) {
  const resolve = reference || references(referenceRecords(goal, graph, null, [
    ...governing.map(row => ({ item: { id: row.behavior_id, statement: row.statement }, source: "behavior catalog" })),
    ...(outcomes?.outcomes || []).map(item => ({ item, source: "outcome catalog" })),
    ...(outcomes?.outcomes || []).map(row => ({ item: { id: row.area_id, name: row.area !== row.area_id ? row.area : null }, source: "outcome report area lookup" })),
  ]));
  // The document heading already identifies this goal; other owners stay explicit.
  const ref = id => resolve(id, goal.id, Infinity, goal.id);
  // A preserved behavior with an open bug against it is not an obligation the
  // goal can still discharge, and the completion audit will say so at close.
  // Saying it here too means the reader does not have to reach that refusal to
  // find out.
  const preserves = (constraint) => (constraint.behavior_id && defectiveBehaviors.has(constraint.behavior_id)
    ? `${ref(constraint.behavior_id)} — defect reported`
    : constraint.behavior_id ? ref(constraint.behavior_id) : "—");
  const sections = [
    // First on a satisfied goal: it is what a person reads before accepting.
    beforeYouAccept ? section("Before you accept", `${beforeYouAccept.text}\n\nDigest: \`${beforeYouAccept.digest}\``) : null,
    section("Outcome", literal(goal.outcome)),
    multilineRecordedBodies(referenceRecords(goal, graph).filter(({ item }) => !["success_criterion", "constraint", "evidence", "finding"].includes(item.type) && !goal.success.some(row => row.id === item.id) && !goal.constraints.some(row => row.id === item.id)), ref),
    outcomesSection(outcomes, ref),
    criteriaSection(goal, graph, ref),
    // A constraint copied from a behavior says so, so a reader can tell an
    // obligation this goal took on from one the catalog already recorded.
    section("Constraints", [table(["Constraint", "Preserves"],
      goal.constraints.map((constraint) => [ref(constraint.id), preserves(constraint)])),
    ...goal.constraints.map(item => `**${ref(item.id)}**\n\n${literal(item.statement)}`),
    // A closed goal keeps the wording it closed on; this says when the catalog has moved since.
    ...goal.constraints.filter((constraint) => catalogChanged.includes(constraint.id)).map((constraint) =>
      `${ref(constraint.id)} keeps this goal's recorded statement of ${ref(constraint.behavior_id)}.\n\nHistorical preservation notice (literal technical source):\n\`\`\`text\n${constraint.id} keeps the statement this goal held when it became ${goal.status}; the catalog's statement of ${constraint.behavior_id} has changed since.\n\`\`\``),
    ].join("\n\n")),
    scopeSection(goal),
    governingSection(governing, unreadable, grain, ref),
    section("Risk", goal.risk.triggers.length
      ? `Level **${goal.risk.level}**, on these triggers:\n\n${list(goal.risk.triggers)}`
      : `Level **${goal.risk.level}**, with no trigger recorded.`),
    authoritySection(goal, ref),
    requiredTestsSection(tests),
    workSection(graph, ref),
    diagramSection(graph, ref),
    goalEnvelopeSection(goal, ref),
    evidenceSection(graph, ref),
    outOfEnvelopeSection(graph, ref),
    reviewerNotesSection(graph, ref),
    findingsSection(graph, ref),
    decisionsSection(graph, ref),
    otherNodesSection(graph, ref),
    relationshipsSection(graph, ref),
  ].filter(Boolean);
  return `${document(`Goal: ${ref(goal.id)}`, goalMeta(goal, graph, ref), sections)}
Generated from \`goal.json\` and \`graph.json\` as they stood at ${goal.updated_at}. Do not edit: the controller rewrites this file on the next state change, and nothing reads it back. Identifier counters are not shown.
`;
}

/* ideas ------------------------------------------------------------------ */

// governs: B-1d2d9ff1
function questionsSection(idea, ref) {
  if (!idea.open_questions.length) return section("Questions", NONE);
  const blocks = idea.open_questions.map((question) => {
    const head = `**${ref(question.id)}** · **${question.status}**\n${literal(question.question)}`;
    return question.answer ? `${head}\n${literal(question.answer)}` : head;
  });
  return section("Questions", blocks.join("\n\n"));
}

// governs: B-1d2d9ff1
function optionsSection(idea, ref) {
  if (!idea.solution_options.length) return section("Solution options", NONE);
  const rows = idea.solution_options.map((option) => [ref(option.id), option.assessment]);
  const details = idea.solution_options.map((option) => {
    const lines = [`**${ref(option.id)}**`, literal(option.description)];
    const parts = [
      ["Benefits", option.benefits],
      ["Costs", option.costs],
      ["Risks", option.risks],
    ].filter(([, values]) => values.length);
    if (parts.length) lines.push(...parts.map(([label, values]) => `- ${label}: ${literal(values.join("; "))}`));
    else lines.push("_No benefits, costs, or risks recorded._");
    return lines.join("\n");
  });
  return section("Solution options", `${table(["Option", "Assessment"], rows)}\n\n${details.join("\n\n")}`);
}

// governs: B-1d2d9ff1
function evaluationsSection(idea, ref) {
  if (!idea.evaluations.length) return section("Evaluations", NONE);
  const blocks = idea.evaluations.map((evaluation) => [
    `### ${ref(evaluation.id)}`,
    "",
    `Conducted ${day(evaluation.conducted_at)} against revision ${evaluation.idea_revision}. Recommendation: **${literal(evaluation.recommendation)}**.`,
    "",
    table(["Dimension", "Assessment", "Rationale", "References"], evaluation.dimensions.map((dimension) => [
      recordedCell(dimension.name), dimension.assessment, recordedCell(dimension.rationale), recordedCell(dimension.references.join(", ")),
    ])),
    "",
    literal(evaluation.summary),
  ].join("\n"));
  return section("Evaluations", blocks.join("\n\n"));
}

// governs: B-1d2d9ff1
function specificationsSection(idea, ref) {
  if (!idea.specifications.length) return section("Specifications", NONE);
  const blocks = idea.specifications.map((specification) => {
    const selected = specification.selected_option_id
      ? idea.solution_options.find((option) => option.id === specification.selected_option_id)
      : null;
    const lines = [
      `### ${ref(specification.id)} · ${specification.status}`,
      "",
      `Written ${day(specification.created_at)} against revision ${specification.idea_revision}${selected ? `, selecting **${ref(selected.id)}**` : ", with no option selected"}.`,
      "",
      literal(specification.summary),
      "",
      table(["Major work", "Kind", "Priority", "Depends on"], specification.major_work.map((work) => [
        ref(work.id), work.kind, work.priority, work.depends_on.map(ref).join(", "),
      ])),
      "",
      `- Validation: ${literal(specification.validation_strategy.join("; ") || "none recorded")}`,
      `- Rollout: ${literal(specification.rollout.join("; ") || "none recorded")}`,
      `- Recovery: ${literal(specification.recovery.join("; ") || "none recorded")}`,
      `- Unresolved questions: ${specification.unresolved_question_ids.map(ref).join(", ") || "none"}`,
    ];
    return lines.join("\n");
  });
  return section("Specifications", blocks.join("\n\n"));
}

// governs: B-54900ab2
// governs: B-1d2d9ff1
export function renderIdea(idea, reference = null) {
  const resolve = reference || references(referenceRecords(null, null, idea));
  const ref = id => resolve(id, idea.id);
  const meta = [
    `> Status: ${idea.status}`,
    `> Revision: ${idea.revision}`,
    `> Source: ${literal(idea.source)}`,
    `> Created: ${day(idea.created_at)} · Updated: ${day(idea.updated_at)}`,
    `> Plans: ${(idea.plan_ids || []).map(ref).join(", ") || "—"}`,
    `> Goals: ${(idea.goal_ids || idea.promoted_goal_ids || []).map(ref).join(", ") || "—"}`,
    `> Tags: ${literal(ideaTags(idea).join(", ")) || "—"}`,
  ];
  const sections = [
    multilineRecordedBodies(referenceRecords(null, null, idea), ref),
    section("Need", `${literal(idea.need)}\n\nBeneficiaries: ${literal(idea.beneficiaries.join(", ") || "none recorded")}.`),
    section("Desired outcomes", list(idea.desired_outcomes)),
    section("Signals", table(["Signal", "Strength", "Reference"], idea.signals.map((signal) => [
      ref(signal.id), signal.strength, recordedCell(signal.reference),
    ]))),
    section("Assumptions", table(["Assumption", "Assessment", "Evidence"], idea.assumptions.map((assumption) => [
      ref(assumption.id), assumption.assessment, assumption.evidence_refs.map(ref).join(", "),
    ]))),
    questionsSection(idea, ref),
    section("Constraints", list(idea.constraints)),
    section("Risks", list(idea.risks)),
    optionsSection(idea, ref),
    evaluationsSection(idea, ref),
    specificationsSection(idea, ref),
  ];
  return `${document(`Idea: ${ref(idea.id)}`, meta, sections.filter(Boolean))}
Generated from \`idea.json\` as it stood at ${idea.updated_at}. Do not edit: the controller rewrites this file on the next state change, and nothing reads it back. Identifier counters are not shown.
`;
}

/** Complete checkpoint choices and obligations; summaries never truncate choices. */
// governs: B-ae66fe4b
export function checkpointDigest(goal, graph, events, since = null) {
  const from = readTimestamp(since);
  const recent = from === null ? events : events.filter(event => readTimestamp(event.timestamp) === null || readTimestamp(event.timestamp) >= from);
  const decisions = graph.nodes.filter(node => node.type === "decision").map(node => ({
    id: node.id, question: node.attributes?.question || node.title, status: node.status,
    provenance: node.attributes?.agent_resolution ? "agent" : node.attributes?.answered_by ? "human" : "unresolved",
    resolution: node.attributes?.agent_resolution || (node.attributes?.answered_by ? { choice: node.attributes.choice, rationale: node.attributes.rationale, by: node.attributes.answered_by, at: node.attributes.answered_at } : null),
  }));
  return {
    goal_id: goal.id, status: goal.status,
    work: graph.nodes.filter(node => node.type === "work_item").map(node => ({ id: node.id, status: node.status })),
    decisions: [...decisions.filter(row => from === null || row.provenance === "unresolved" || recent.some(event => event.payload?.node_id === row.id)),
      ...recent.filter(event => event.payload?.decision).map(event => ({ id: event.id, question: event.payload.decision.action, status: "recorded", provenance: "agent", resolution: event.payload.decision }))],
    criterion_changes: recent.filter(event => event.type === "goal.amended" || (event.type === "decision.answered" && (event.payload?.amended?.length > 0 || event.payload?.wording_changed))).map(event => ({ id: event.id, timestamp: event.timestamp, ...event.payload })),
    ignored_findings: graph.nodes.filter(node => node.type === "finding" && node.status === "ignored").map(node => ({ id: node.id, summary: node.attributes?.summary || node.title, adjudication: node.attributes?.adjudication })),
    unresolved_obligations: graph.nodes.filter(node => ["decision", "work_item", "finding", "success_criterion", "constraint"].includes(node.type) && !["done", "verified", "resolved", "waived", "superseded", "ignored"].includes(node.status)).map(node => ({ id: node.id, type: node.type, status: node.status, title: node.title })),
    full_record: ".gdd/goals/" + goal.id + "/events.jsonl",
    graph_record: ".gdd/goals/" + goal.id + "/graph.json",
  };
}
