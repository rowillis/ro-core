// Process designer: Rodney Willis
import { createHash } from "node:crypto";
import { fail, fingerprint, stable } from "./core.mjs";
import { validateAgainst } from "./schema.mjs";

// governs: B-534cad04
export const PROPOSAL_EFFECTS = ["outcome_scope", "destructive_irreversible", "trust_regulated_data", "breaking"];

/** Provenance is an object naming its run, role and rung; null, a partial object or any other form is no producer. */
// governs: B-534cad04
export function attributedProducer(producer) {
  return Boolean(producer) && typeof producer === "object" && !Array.isArray(producer)
    && typeof producer.run_id === "string" && Boolean(producer.run_id)
    && typeof producer.role === "string" && Boolean(producer.role)
    && Boolean(producer.rung) && typeof producer.rung === "object";
}

/** The latest `decision.proposed` for a decision that no `decision.proposal_withdrawn` has cleared. */
// governs: B-534cad04
export function liveProposalEvent(events, decisionId) {
  const withdrawn = new Set(events.filter(event => event.type === "decision.proposal_withdrawn").map(event => event.payload.proposal_id));
  return events.findLast(event => event.type === "decision.proposed" && event.payload.proposal.decision_id === decisionId
    && !withdrawn.has(event.payload.proposal_id));
}

/**
 * The payload is closed; missing delivery checks cannot become implicit approval.
 * `retired` is for applying an already-resolved proposal only: a constraint it
 * lists that a recorded retirement has since removed from the goal (its node
 * superseded) is no longer an obligation, so it does not count as missing.
 * Unknown constraints, ones whose node is not retired, and standing
 * constraints the proposal never listed still refuse.
 */
// governs: B-534cad04
// governs: B-b3fdbbf3
export function validateProposal(processRoot, payload, goal, graph, { retired = false } = {}) {
  const errors = validateAgainst(processRoot, "decision-proposal.schema.json", payload, "proposal");
  if (errors.length) fail(!payload?.coverage_before || !payload?.coverage_after ? "resolution_incomplete" : "invalid_value", "Proposal must match gdd-decision-proposal/1", { errors });
  const nodes = new Map(graph.nodes.map(node => [node.id, node]));
  const retiredConstraint = id => retired && nodes.get(id)?.type === "constraint" && nodes.get(id).status === "superseded";
  const missing = [...payload.outcome_ids.filter(id => !(goal.outcomes || []).includes(id)),
    ...payload.constraint_ids.filter(id => !goal.constraints.some(row => row.id === id) && !retiredConstraint(id)),
    ...payload.evidence_refs.filter(id => nodes.get(id)?.type !== "evidence" || nodes.get(id).attributes.admissible === false)];
  if (missing.length || (goal.outcomes?.length && !payload.outcome_ids.length)
    || goal.constraints.some(row => !payload.constraint_ids.includes(row.id))) {
    fail("resolution_incomplete", "Resolve every outcome, mandatory constraint and evidence reference", { missing });
  }
  if (new Set(payload.rejected.map(row => row.option)).size !== payload.rejected.length
    || payload.rejected.some(row => row.option === payload.selected)) fail("invalid_value", "Selected and rejected options must be distinct");
  const planned = payload.effects.planned_break_authorization;
  if (planned) {
    const authorization = nodes.get(planned);
    if (authorization?.type !== "decision" || authorization.status !== "resolved" || !authorization.attributes.answered_by
      || authorization.attributes.agent_resolution) fail("resolution_incomplete","A planned break requires a prior actual human authorization reference");
  }
  const seen = new Set();
  const additions = new Set();
  const dispositions = new Set();
  for (const op of payload.amendment || []) {
    const category = /success/.test(op.operation) ? "success" : /constraint|preserves/.test(op.operation) ? "constraint"
      : /input_forms/.test(op.operation) ? "input_forms" : /resolves/.test(op.operation) ? "resolves" : "retires";
    if (op.operation.startsWith("input_forms_") && op.target !== "input_forms") fail("invalid_value","Input form operations bind the input_forms target");
    if (op.operation.startsWith("add_")) {
      if (additions.has(op.target)) fail("invalid_value","Proposal-local addition keys must be distinct");
      additions.add(op.target);
    }
    if (["preserves","retires"].includes(op.operation)) {
      if (dispositions.has(op.target)) fail("invalid_value","Conflicting behavior dispositions");
      dispositions.add(op.target);
    }
    const key = `${category}:${op.target}`;
    if (seen.has(key)) fail("invalid_value", "Duplicate or conflicting amendment target", { target: op.target });
    seen.add(key);
    if (op.operation === "retire_constraint" || op.operation === "amend_constraint") {
      const row = goal.constraints.find(row => row.id === op.target);
      if (!row || row.behavior_id || op.operation === "retire_constraint") {
        fail("resolution_incomplete", "Agent amendments cannot remove mandatory constraints or rewrite preservation obligations", { target: op.target });
      }
    }
    if (op.operation === "withdraw_resolves" && op.target === goal.origin?.defect_behavior_id) {
      fail("resolution_incomplete", "The origin-root delivery obligation remains mandatory", { target: op.target });
    }
    if (/^(add_|amend_)/.test(op.operation) && (typeof op.after !== "string" || !op.after.trim())) fail("invalid_value", "A claim replacement is a nonempty statement");
    if (/^add_/.test(op.operation) && (op.before !== null || nodes.has(op.target))) fail("invalid_value", "Additions use unused proposal-local keys and explicit absence");
    if (/^(retire_|withdraw_)/.test(op.operation) && op.after !== null) fail("invalid_value", "Removal uses explicit null");
    if (op.operation === "input_forms_clear" && op.after !== null) fail("invalid_value", "Input-form clearing uses null");
    if (op.operation === "input_forms_replace" && (!Array.isArray(op.after) || !op.after.length || op.after.some(row =>
      !row || Object.keys(row).sort().join() !== ["accepts","because","input","otherwise","usage"].sort().join()
      || Object.values(row).some(value => typeof value !== "string" || !value.trim() || value.includes("|"))))) {
      fail("invalid_value", "Input forms require closed five-field rows");
    }
  }
  return payload;
}

// governs: B-6dcf1078
const FINGERPRINTED_PARTS = ["catalog", "outcomes", "goal", "decision", "evidence"];

/** A proposal.assessed request is the legacy full copy or the slim fingerprinted record; anything else is neither and is never inferred. */
// governs: B-6dcf1078
export function assessmentRecordForm(request) {
  if (!request || typeof request !== "object" || Array.isArray(request)) return null;
  if (!Object.hasOwn(request, "record_form")) return Object.hasOwn(request, "catalog") ? "legacy" : null;
  if (request.record_form !== "fingerprinted" || typeof request.request_fingerprint !== "string") return null;
  return FINGERPRINTED_PARTS.every(part => !Object.hasOwn(request, part) && typeof request[`${part}_fingerprint`] === "string") ? "fingerprinted" : null;
}

/** Readers take the request from a recorded assessment only after its form is one of the two recognized; the code names the reader's refusal. */
// governs: B-6dcf1078
export function recordedAssessmentRequest(payload, code = "assessment_mismatch") {
  const request = payload?.request;
  if (!assessmentRecordForm(request)) fail(code, "proposal.assessed carries an unrecognized request record form");
  return request;
}

/** The committed event keeps the identity and judgement fields readers use and fingerprints the bulky parts; request.json holds the full request. */
// governs: B-6dcf1078
export function fingerprintedRequestRecord(request, requestFingerprint) {
  const { catalog, outcomes, goal, decision, evidence, ...kept } = request;
  return { ...kept, record_form: "fingerprinted", request_fingerprint: requestFingerprint, catalog_fingerprint: fingerprint(catalog),
    outcomes_fingerprint: fingerprint(outcomes), goal_fingerprint: fingerprint(goal), decision_fingerprint: fingerprint(decision),
    evidence_fingerprint: fingerprint(evidence) };
}

/** The exact key set a reference record carries, so a partial match is never read as one. */
// governs: B-dec26288
const REFERENCE_KEYS = ["record_form", "of_event", "request_fingerprint", "omitted"].sort().join();

/** A nested correction request stored as a reference to an earlier event's request; the closed form, never inferred from a partial match. */
// governs: B-dec26288
function isRequestReference(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value) && value.record_form === "reference"
    && Object.keys(value).sort().join() === REFERENCE_KEYS
    && typeof value.of_event === "string" && typeof value.request_fingerprint === "string"
    && Boolean(value.omitted) && Number.isInteger(value.omitted.bytes) && typeof value.omitted.sha256 === "string";
}

/**
 * Notes an assessed request a later nested copy may refer to. Only a fingerprinted request with
 * nothing nested qualifies, so the copy a reference stands for is exactly what that event stores.
 */
// governs: B-dec26288
export function rememberAssessedRequest(earlier, eventId, request) {
  if (assessmentRecordForm(request) !== "fingerprinted" || request.correction?.request || earlier.has(request.request_fingerprint)) return;
  earlier.set(request.request_fingerprint, { id: eventId, json: JSON.stringify(request) });
}

// governs: B-dec26288
function nestedRequestRecord(prior, code, earlier) {
  const compacted = compactedAssessmentRequest(prior, code, earlier);
  if (prior.correction?.request) return compacted;
  const slim = compacted ?? prior;
  const json = JSON.stringify(slim);
  const hit = earlier.get(slim.request_fingerprint);
  if (!hit || hit.json !== json) return compacted;
  return { record_form: "reference", of_event: hit.id, request_fingerprint: slim.request_fingerprint,
    omitted: { bytes: Buffer.byteLength(json), sha256: createHash("sha256").update(json).digest("hex") } };
}

/**
 * The slim form of a stored request record, or null when it already holds nothing to drop.
 * A legacy record is a byte copy of the whole request it was bound to, so fingerprinting what
 * the log holds reproduces the fingerprint the assessment carried, and the full request stays
 * in request.json beside the run. A nested correction request is rewritten the same way, and an
 * unrecognized record form at either level refuses rather than being inferred.
 * A nested correction request that is byte for byte an earlier assessed request in the same log
 * (`earlier`, built with rememberAssessedRequest) is replaced by a reference to that event
 * recording the size and sha256 of the copy it stood for.
 */
// governs: B-dec26288
export function compactedAssessmentRequest(request, code = "assessment_mismatch", earlier = new Map()) {
  const form = assessmentRecordForm(request);
  if (!form) fail(code, "proposal.assessed carries an unrecognized request record form");
  const prior = request.correction?.request;
  const nested = prior && !isRequestReference(prior) ? nestedRequestRecord(prior, code, earlier) : null;
  const corrected = record => (nested ? { ...record, correction: { ...record.correction, request: nested } } : record);
  if (form === "fingerprinted") return nested ? corrected(request) : null;
  const removed = JSON.stringify({ catalog: request.catalog, outcomes: request.outcomes, goal: request.goal, decision: request.decision, evidence: request.evidence });
  const record = fingerprintedRequestRecord(request, fingerprint(request));
  record.omitted = { bytes: Buffer.byteLength(removed), sha256: createHash("sha256").update(removed).digest("hex") };
  return corrected(record);
}

/** Names the validator that judges an assessment recorded now; an older payload names the older identity it was judged under. */
// governs: B-da39e2e2
// governs: B-f4c57de0
export const PROPOSAL_ASSESSMENT_VALIDATOR = "gdd-proposal-assessment-validator/2";

/**
 * Every validator a recorded assessment can name, by identity. A change to validateProposalAssessment
 * that can judge an old report differently keeps the old function here under its old identity and
 * records a new identity for the new one, so a reader re-derives a payload with the validator that produced it.
 * Identity /1 read a frame whose markers each owned their whole line; /2 reads an opening marker that only ends its line.
 */
// governs: B-da39e2e2
// governs: B-f4c57de0
export const PROPOSAL_ASSESSMENT_VALIDATORS = new Map([
  ["gdd-proposal-assessment-validator/1", (processRoot, stdout, request, previous = null) => validateProposalAssessment(processRoot, stdout, request, previous, readWholeLineReportFrame)],
  [PROPOSAL_ASSESSMENT_VALIDATOR, validateProposalAssessment],
]);

/**
 * The report frame gdd-proposal-assessment-validator/1 read, kept so a payload that names /1 re-derives as it was judged:
 * both markers owned their whole line, and one diagnostic named no line.
 */
// governs: B-f4c57de0
export function readWholeLineReportFrame(stdout) {
  const text = String(stdout ?? "");
  const frames = [...text.matchAll(/^GDD_REPORT_BEGIN\r?\n([\s\S]*?)^GDD_REPORT_END\s*$/gm)];
  if (frames.length !== 1 || (text.match(/^GDD_REPORT_BEGIN\s*$/gm) || []).length !== 1
    || (text.match(/^GDD_REPORT_END\s*$/gm) || []).length !== 1) return { body: null, diagnostics: ["Expected one whole-line report frame"] };
  return { body: frames[0][1], diagnostics: [] };
}

// governs: B-742c5e7e, B-c5b2d7dc
const FRAME_FORM = "one line ending in GDD_REPORT_BEGIN, the JSON report, then a line holding only GDD_REPORT_END";

/**
 * The one report frame in recorded advisor stdout. An advisor cannot control whether its last narration ended with a
 * newline, so the opening marker only has to end its line and anything before it on that line is narration. The closing
 * marker still owns its whole line, so a marker inside the report JSON or inside prose quoting the protocol opens and
 * closes nothing. Any other shape is refused, and each diagnostic names the line it rejected and the form expected.
 */
// governs: B-742c5e7e, B-c5b2d7dc
export function readReportFrame(stdout) {
  const raw = String(stdout ?? "").split(/\r?\n/);
  const lines = raw.map(line => line.replace(/[ \t\r]+$/, ""));
  const refuse = text => ({ body: null, diagnostics: [`${text} A report frame is ${FRAME_FORM}.`] });
  const numbers = indexes => indexes.map(index => index + 1).join(", ");
  const opens = lines.flatMap((line, index) => line.endsWith("GDD_REPORT_BEGIN") ? [index] : []);
  const closes = lines.flatMap((line, index) => line === "GDD_REPORT_END" ? [index] : []);
  if (opens.length > 1) return refuse(`Lines ${numbers(opens)} each end in GDD_REPORT_BEGIN, so no one frame is the report.`);
  if (closes.length > 1) return refuse(`Lines ${numbers(closes)} each hold only GDD_REPORT_END, so no one frame is the report.`);
  if (!opens.length) {
    const stray = lines.findIndex(line => line.includes("GDD_REPORT_BEGIN"));
    return refuse(stray < 0
      ? `No line of the ${lines.length} read ends in GDD_REPORT_BEGIN.`
      : `Line ${stray + 1} carries GDD_REPORT_BEGIN with more output after it on the same line.`);
  }
  if (!closes.length) return refuse(`The frame opened on line ${opens[0] + 1} is never closed.`);
  if (closes[0] < opens[0]) return refuse(`GDD_REPORT_END on line ${closes[0] + 1} comes before the GDD_REPORT_BEGIN on line ${opens[0] + 1}.`);
  return { body: raw.slice(opens[0] + 1, closes[0]).join("\n"), diagnostics: [] };
}

/**
 * The assessment form an advisor completes: request-owned identifiers written in, every judgment open. In a correction
 * round the form also carries the correction binding and the prior round's resolved judgments, so only open ones change.
 */
// governs: B-c5b2d7dc
export function proposalReportSkeleton(request, round = null) {
  const open = () => ({ verdict: "unresolved", rationale: "", evidence_refs: [] });
  const identity = { protocol: "gdd-proposal-assessment/1", request_id: request.request_id, goal_id: request.goal_id, decision_id: request.decision_id, proposal_id: request.proposal_id,
    proposal_revision: request.proposal_revision, proposal_digest: request.proposal_digest, reviewed_fingerprint: request.reviewed_fingerprint };
  const operations = request.payload.amendment || [];
  const prior = request.correction?.report ?? null;
  const carried = value => (value && typeof value === "object" && value.verdict !== "unresolved" ? structuredClone(value) : open());
  const report = { ...identity, complete: false, delivery: carried(prior?.delivery), constraints: carried(prior?.constraints),
    effects: Object.fromEntries(PROPOSAL_EFFECTS.map(key => [key, carried(prior?.effects?.[key])])),
    amendments: operations.map((op, index) => ({ index, target: op.target, before: op.before, after: op.after,
      judgment: carried((prior?.amendments || []).find(row => row.index === index)?.judgment) })) };
  if (request.correction) report.correction = { request_id: request.correction.request.request_id, stdout_fingerprint: request.correction.stdout_fingerprint, replacements: [] };
  return { closed: { ...identity, round, evidence_ids: request.payload.evidence_refs, amendment_indexes: operations.map((_, index) => index) }, report };
}

/** Formats the request's allowed EVD-* IDs for actionable assessment validation diagnostics. */
// governs: B-c5b2d7dc
function allowedEvidenceSummary(request) {
  return (request?.payload?.evidence_refs ?? []).join(", ") || "(empty — use [])";
}

/** Closed reports bind every judgment to the exact request and amendment. */
// governs: B-c5b2d7dc
// governs: B-742c5e7e
export function validateProposalAssessment(processRoot, stdout, request, previous = null, readFrame = readReportFrame) {
  const frame = readFrame(stdout);
  if (frame.diagnostics.length) return { code: "assessment_invalid", diagnostics: frame.diagnostics, report: null };
  let report;
  try { report = JSON.parse(frame.body); } catch { return { code: "assessment_invalid", diagnostics: ["Report JSON is unreadable"], report: null }; }
  const omitted = new Set();
  const missingJudgment = () => ({verdict:"unresolved",rationale:"Required judgment was omitted from the report",evidence_refs:[]});
  if (report && typeof report === "object" && !Array.isArray(report)) {
    for (const key of ["delivery","constraints"]) if (!Object.hasOwn(report,key)) {report[key]=missingJudgment();omitted.add(key);}
    if (!Object.hasOwn(report,"effects")) report.effects={};
    if (report.effects && typeof report.effects === "object" && !Array.isArray(report.effects)) {
      for (const key of PROPOSAL_EFFECTS) if (!Object.hasOwn(report.effects,key)) {report.effects[key]=missingJudgment();omitted.add(`effects.${key}`);}
    }
    if (!Object.hasOwn(report,"amendments")) report.amendments=[];
    if (!Object.hasOwn(report,"complete")) report.complete=false;
  }
  const errors = validateAgainst(processRoot, "proposal-assessment.schema.json", report, "assessment");
  if (errors.length) return { code: "assessment_invalid", diagnostics: errors, report: null };
  for (const key of ["request_id","goal_id","decision_id","proposal_id","proposal_revision","proposal_digest","reviewed_fingerprint"]) {
    if (report[key] !== request[key]) return { code: "assessment_invalid", diagnostics: [`Mismatched ${key}`], report: null };
  }
  const operations = request.payload.amendment || [];
  if (new Set(report.amendments.map(row => row.index)).size !== report.amendments.length
    || report.amendments.some(row => !operations[row.index] || row.target !== operations[row.index].target
      || stable(row.before) !== stable(operations[row.index].before) || stable(row.after) !== stable(operations[row.index].after))) {
    return { code: "assessment_invalid", diagnostics: ["Amendment judgments do not bind exact operations"], report: null };
  }
  const judgments = { delivery: report.delivery, constraints: report.constraints, ...Object.fromEntries(PROPOSAL_EFFECTS.map(key => [`effects.${key}`,report.effects[key]])),
    ...Object.fromEntries(report.amendments.map(row => [`amendments.${row.index}`,row.judgment])) };
  if (previous) {
    if (!report.correction || report.correction.request_id !== previous.request.request_id
      || report.correction.stdout_fingerprint !== previous.stdout_fingerprint) {
      return { code: "assessment_invalid", diagnostics: [`Correction must bind preceding request_id (${previous.request.request_id}) and stdout_fingerprint (${previous.stdout_fingerprint})`], report: null };
    }
    const replacements = report.correction.replacements;
    const seenTargets = new Set();
    const dupTarget = replacements.find(row => seenTargets.has(row.target) ? true : (seenTargets.add(row.target), false))?.target;
    if (dupTarget !== undefined) return { code: "assessment_invalid", diagnostics: [`Duplicate correction.replacements target ${JSON.stringify(dupTarget)}`], report: null };
    const badTarget = replacements.find(row => !judgments[row.target])?.target;
    if (badTarget !== undefined) return { code: "assessment_invalid", diagnostics: [`Unknown correction.replacements target ${JSON.stringify(badTarget)} (must match an assessment judgment key)`], report: null };
    for (const row of replacements) {
      const badRef = row.evidence_refs.find(id => !request.payload.evidence_refs.includes(id));
      if (badRef !== undefined) {
        return { code: "assessment_invalid", diagnostics: [`Unknown correction.replacements evidence_refs entry ${JSON.stringify(badRef)} for ${row.target}: use ONLY EVD-* IDs listed in request.payload.evidence_refs (${allowedEvidenceSummary(request)}) (at least one EVD-* ID is required in replacements)`], report: null };
      }
    }
    const prior = previous.report;
    if (prior) {
      const retained = { delivery: prior.delivery, constraints: prior.constraints, ...Object.fromEntries(PROPOSAL_EFFECTS.map(key => [`effects.${key}`,prior.effects[key]])),
        ...Object.fromEntries(prior.amendments.map(row => [`amendments.${row.index}`,row.judgment])) };
      for (const [key,value] of Object.entries(retained)) {
        if (value.verdict === "unresolved") continue;
        if (omitted.has(key)) {
          if (key.startsWith("effects.")) report.effects[key.slice(8)] = value;
          else report[key] = value;
        } else if (!judgments[key]) {
          if (key.startsWith("amendments.")) report.amendments.push(prior.amendments.find(row => `amendments.${row.index}` === key));
        } else if (fingerprint(value) !== fingerprint(judgments[key]) && !report.correction.replacements.some(row => row.target === key)) {
          return { code: "assessment_invalid", diagnostics: [`Unsupported replacement of ${key}`], report: null };
        }
      }
    }
  } else if (report.correction) return { code: "assessment_invalid", diagnostics: ["Unexpected correction"], report: null };
  const all = [report.delivery,report.constraints,...Object.values(report.effects),...report.amendments.map(row=>row.judgment)];
  const unknownEvidence = all.flatMap(row => row.evidence_refs).find(id => !request.payload.evidence_refs.includes(id));
  if (unknownEvidence !== undefined) {
    return { code: "assessment_invalid", diagnostics: [`Unknown evidence_refs entry ${JSON.stringify(unknownEvidence)}: use ONLY EVD-* IDs listed in request.payload.evidence_refs (${allowedEvidenceSummary(request)}), never file paths or B-/DEC-/WORK-/FIND- IDs (use [] if none)`], report: null };
  }
  if (!report.complete || report.amendments.length !== operations.length || all.some(row=>row.verdict === "unresolved")) {
    return { code: "assessment_incomplete", diagnostics: ["Complete resolved delivery, constraints, effects and amendment coverage are required"], report };
  }
  const retained = PROPOSAL_EFFECTS.filter(key=>report.effects[key].verdict === "present" || (request.payload.effects[key].verdict === "present" && !(key === "breaking" && request.planned_break_authorization)));
  const positive = !retained.length && report.delivery.verdict === "preserved" && report.constraints.verdict === "preserved"
    && report.amendments.every(row=>row.judgment.verdict === "preserved")
    && PROPOSAL_EFFECTS.every(key=>request.payload.effects[key].verdict === "absent" || (key === "breaking" && request.planned_break_authorization));
  return { report, positive, retained, code: positive ? null : retained.length ? "human_decision_required" : "assessment_rejected", diagnostics: [] };
}
