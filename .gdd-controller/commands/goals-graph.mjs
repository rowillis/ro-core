// Process designer: Rodney Willis
// Goal authority, graph nodes/edges, evidence admissibility, invalidation, compaction, reconciliation, and migration commands.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DIGEST_FORMS, digestFormOf } from "../lib/anchors.mjs";
import { behaviorReadFailure, latestCurrentEvidence, listGoals, preservationDigestForm, readBehavior, requiredRepairs } from "../lib/audit.mjs";
import { headDeclarationsDigest, trimAsciiWhitespace, validChangedPath, workingTreeDeclarationsDigest } from "../lib/behavior-gates.mjs";
import { WORDING_CORRECTION_OPTIONS, controllerBlockingClaim, correctionAppliable, currentAdjudicationBindings, effectiveGapVerdict, effectiveReceiptFingerprint, latestAmendmentVerdicts, pendingAdjudications, readCertifyReceipts, recordableCertifyReceipt, reviewContract, unsettledCertificationReview } from "../lib/certification-report.mjs";
import { writeCertificationRecord } from "../lib/close-gates.mjs";
import { allocateId, existsSync, fail, fingerprint, loadEvents, paths, readJson, relative, slashPath, writeJsonAtomic, writeTextAtomic } from "../lib/core.mjs";
import { readTimestamp } from "../lib/cost.mjs";
import { canonicalDecisionKey, reviewerVerdict, wordingCorrectionLine, wordingCorrections } from "../lib/envelope.mjs";
import { repairGoalEventIds } from "../lib/goal-history.mjs";
import { reconcileGoalCore } from "../lib/goal-reconcile.mjs";
import { malformedGrants, refuseMalformedAuthority } from "../lib/grant.mjs";
import { filesAtCommit } from "../lib/narrowing.mjs";
import { references } from "../lib/presentation.mjs";
import { assessmentRecordForm, compactedAssessmentRequest, rememberAssessedRequest } from "../lib/proposals.mjs";
import { validateAgainst } from "../lib/schema.mjs";
import { currentHead } from "../lib/staleness.mjs";
import { EDGE_TYPES, EVIDENCE_KINDS, FINDING_CLOSED, NODE_STATUSES, NODE_TYPES, transitionAllowed, transitionsFor } from "../lib/transitions.mjs";
import { GoalTx, OWNED_ATTRIBUTES, approvalExcusedByDryRun, attributesFrom, bool, commands, configuredReviewer, define, fields, humanApproval, lockGoalWrite, many, observationText, one, oneOf, operationIdFor, optionalValue, replayCheck, required, resolveGoal, resolveGoalId, reviewCodeState, unlockGoalWrite, writeGoalSnapshot } from "./_runtime.mjs";

/* authority -------------------------------------------------------------- */

/**
 * A pre-authorization is a standing human grant for one repeated action inside
 * a stated envelope, per controller/human-control-policy.md. It is granted by a
 * person, readable by anything about to take the action, and revocable. The
 * envelope is required: a grant with no limits, no way back, and nothing
 * watching is not bounded, and the policy only permits bounded ones.
 */
// governs: B-3c9c3a53, B-ba79041a
const activeGrant = (entry) => entry && typeof entry === "object" && !entry.revoked_at;

// governs: B-3c9c3a53, B-d7bc3a52
define("goal preauthorize", (context) => {
  const goalId = resolveGoalId(context);
  const tx = new GoalTx(context, goalId);
  refuseMalformedAuthority(tx.goal);
  const grantedBy = humanApproval(context, "pre-authorizing an action");
  const action = required(context.flags, "action");
  const limits = many(context.flags, "limit");
  if (!limits.length) fail("missing_argument", "--limit is required: a pre-authorization without limits is not bounded");
  const grant = {
    id: allocateId(tx.graph.next_sequences, "PAU", (tx.goal.authority.preauthorized_actions || []).map((item) => item.id)),
    action: String(action),
    environment: required(context.flags, "environment"),
    limits,
    recovery: required(context.flags, "recovery"),
    observability: required(context.flags, "observability"),
    granted_by: grantedBy,
    granted_at: context.now,
    revoked_at: null,
    revoked_by: null,
    revocation_reason: null,
  };
  const live = (tx.goal.authority.preauthorized_actions || []).find((item) => activeGrant(item) && item.action === grant.action);
  if (live) {
    fail("duplicate_preauthorization", `${live.id} already pre-authorizes ${grant.action}; revoke it before granting another`, {
      authorization: live.id, action: grant.action,
    });
  }
  tx.goal.authority.preauthorized_actions.push(grant);
  tx.changes.push(`+preauthorization ${grant.id} ${grant.action}`);
  return tx.commit("goal.preauthorized", { authorization: grant.id, action: grant.action, granted_by: grantedBy });
});

// governs: B-1b7acd55
define("goal revoke-authorization", (context) => {
  const goalId = resolveGoalId(context);
  const tx = new GoalTx(context, goalId);
  refuseMalformedAuthority(tx.goal);
  const id = required(context.flags, "authorization");
  const reason = required(context.flags, "reason");
  const grant = (tx.goal.authority.preauthorized_actions || []).find((item) => item.id === id);
  if (!grant) fail("unknown_preauthorization", `no such pre-authorization: ${id}`, { authorization: id });
  if (grant.revoked_at) fail("already_revoked", `${id} was revoked at ${grant.revoked_at}`, { authorization: id });
  // Revoking narrows authority, so it needs no approver; the actor is enough.
  grant.revoked_at = context.now;
  grant.revoked_by = context.actor;
  grant.revocation_reason = String(reason);
  tx.changes.push(`~preauthorization ${id} revoked`);
  return tx.commit("goal.authorization_revoked", { authorization: id, action: grant.action, reason: String(reason) });
});

// governs: B-d7bc3a52
define("goal repair-authority", (context) => {
  const goalId = resolveGoalId(context);
  const tx = new GoalTx(context, goalId);
  const malformed = malformedGrants(tx.goal);
  if (!malformed.length) fail("no_change", "authority.preauthorized_actions holds no malformed entries");
  const approver = humanApproval(context, "discarding recorded authority");
  // The discarded content is written verbatim into the event: state this
  // command cannot interpret leaves the goal, but not the history.
  const discarded = malformed.map(({ entry, index }) => ({ index, entry }));
  const drop = new Set(malformed.map((item) => item.index));
  tx.goal.authority.preauthorized_actions = tx.goal.authority.preauthorized_actions.filter((_, index) => !drop.has(index));
  for (const item of discarded) tx.changes.push(`-preauthorization[${item.index}] (malformed)`);
  return tx.commit("goal.authority_repaired", { approved_by: approver, discarded });
});

// governs: B-ba79041a
define("authorizations", (context) => {
  const goalId = resolveGoalId(context);
  const goal = readJson(paths.goal(context.workspace, goalId));
  const entries = goal.authority?.preauthorized_actions || [];
  const action = one(context.flags, "action");
  const active = entries.filter(activeGrant);
  const matching = action && action !== true ? active.filter((item) => item.action === String(action)) : active;
  return {
    ok: action && action !== true ? matching.length > 0 : true,
    command: "authorizations",
    code: action && action !== true && !matching.length ? "not_preauthorized" : undefined,
    goal_id: goalId,
    action: action && action !== true ? String(action) : undefined,
    active: matching,
    revoked: entries.filter((item) => item && typeof item === "object" && item.revoked_at).map((item) => item.id),
    malformed: malformedGrants(goal).map((item) => item.index),
  };
});

/* work ------------------------------------------------------------------ */

// governs: B-82843dda, B-9af66546, B-b28d848c, B-5ee48c5d, B-7b5636b7, B-e9f7a55d, B-ea3bdf61
define("node add", (context) => {
  const goalId = resolveGoalId(context);
  const tx = new GoalTx(context, goalId);
  const type = oneOf(required(context.flags, "type"), NODE_TYPES, "--type");
  if (type === "evidence") fail("wrong_command", "record evidence with `gdd evidence record` so the fingerprint is computed");
  if (type === "goal") fail("wrong_command", "create goals with `gdd goal start`");
  // A decision and a waiver each record who owns them; the generic route
  // records nobody, so both go through the commands that do.
  if (type === "decision") fail("wrong_command", "raise a decision with `gdd decide request`, and answer it with `gdd decide answer`");
  const status = optionalValue(context.flags, "status");
  if (status !== null) oneOf(status, NODE_STATUSES, "--status");
  // No node starts life waived: waiving is a decision with an owner, made
  // through finding waive or work waive, and nothing else waives at all.
  if (status === "ignored") fail("wrong_command", "Only finding ignore records an ignored finding");
  if (status === "waived") {
    fail("wrong_command", `a ${type} is not created waived; waive a finding with \`gdd finding waive\` or work with \`gdd work waive\`, which record who decided it`, { type });
  }
  // Completed work and resolved findings carry criterion/overlap/resolution gates.
  if (type === "work_item" && status === "done") {
    fail("wrong_command", "a work_item is not created done; finish work with `gdd work done`, which checks criterion claims, changed paths, reuse, and behavior overlap", { type, status });
  }
  if (type === "finding" && status === "resolved") {
    fail("wrong_command", "a finding is not created resolved; resolve findings with `gdd finding resolve`, which records the resolution", { type, status });
  }
  // The applied wording-correction pairs are the controller's: a forged one
  // would carry evidence across a change no reviewer listed.
  let attributes = attributesFrom(context.flags, "attr", ["wording_corrections_applied", "review_id", "report_key", "adjudication", "check_ids", "impact", "review_evidence", "independent_assessment", "ignore_disagreement", "required_repair", "repair_work_id"]);
  // The generic route writes a resolution under the same rule finding resolve does.
  if (Object.hasOwn(attributes, "resolution")) observationText(typeof attributes.resolution === "string" ? attributes.resolution : JSON.stringify(attributes.resolution), "--attr resolution=");
  if (type === "source_change") {
    // Held to the same rule as `work done --changed`, so the direct route cannot
    // put a path into the overlap check that the flag would have refused.
    const listed = [].concat(attributes.paths || [], attributes.path || []);
    if (!listed.length) {
      fail("missing_argument", "a source_change records paths: pass --attr 'paths=[\"lib/a.mjs\"]', or record it with `work done --changed`", { type });
    }
    const validated = listed.map((candidate) => {
      if (typeof candidate !== "string") {
        fail("invalid_value", "every recorded path must be a string", { type, entry: candidate });
      }
      return validChangedPath(trimAsciiWhitespace(candidate), "--attr paths=");
    });
    // Stored as validated, not as typed. Keeping the raw spelling beside a
    // validated copy is how the padded path survived round two: the graph would
    // hold one string while the close matched and recorded another.
    attributes = { ...attributes, paths: validated };
    delete attributes.path;
  }
  const node = tx.addNode(type, required(context.flags, "title"), {
    status,
    attributes,
  });
  for (const entry of many(context.flags, "link")) {
    const [relation, target] = fields(entry, 2);
    tx.addEdge(node.id, target, relation);
  }
  for (const entry of many(context.flags, "link-from")) {
    const [relation, source] = fields(entry, 2);
    tx.addEdge(source, node.id, relation);
  }
  return tx.commit("node.added", { node_id: node.id, type, status: node.status });
});

// governs: B-74adcaf1, B-9af66546, B-0c34c82c, B-7b5636b7, B-e9f7a55d, B-ea3bdf61
define("node status", (context) => {
  const goalId = resolveGoalId(context);
  const tx = new GoalTx(context, goalId);
  const nodeId = required(context.flags, "node");
  const to = oneOf(required(context.flags, "to"), NODE_STATUSES, "--to");
  /**
   * Evidence is the record of a check that ran, and the completion audit counts
   * only the verified ones. A bare status move therefore withdrew admissible
   * evidence from under a criterion that kept reading `verified`, with no
   * finding, no invalidation, and nothing in the audit naming what happened.
   * Retiring evidence is `invalidate`'s job, which raises that finding.
   */
  const target = tx.node(nodeId);
  if (target.attributes?.required_repair) fail("wrong_command", "Required repair work is recorded through work and evidence commands");
  if (to === "ignored" || target.attributes?.review_id) fail("wrong_command", "Review adjudication is recorded only by finding resolve or finding ignore");
  if (target.type === "evidence") {
    fail("wrong_command", `${nodeId} is evidence: supersede it with \`gdd invalidate\` on what it verifies, or record fresh evidence`, { node_id: nodeId });
  }
  // A waiver is a decision someone has to own: `finding waive` and `work
  // waive` name the person, or the agent under an autonomous grant, and the
  // end-of-run report lists them. A bare status move to waived owned nothing.
  if (target.type === "decision") {
    fail("wrong_command", `${nodeId} is a decision: \`gdd decide answer\` records the choice and the person who made it`, { node_id: nodeId });
  }
  if (to === "waived") {
    const command = target.type === "finding" ? "`gdd finding waive`" : target.type === "work_item" ? "`gdd work waive`" : "nothing: only findings and work are waived, by `gdd finding waive` and `gdd work waive`";
    fail("wrong_command", `${nodeId} is not waived by a status move; it is waived with ${command}, which records who decided it`, { node_id: nodeId, type: target.type });
  }
  if (target.type === "work_item" && to === "done") {
    fail("wrong_command", `${nodeId} is a work_item: finish it with \`gdd work done\` so criterion claims, changed paths, reuse, and behavior overlap are checked`, {
      node_id: nodeId, type: target.type, status: to,
    });
  }
  if (target.type === "finding" && to === "resolved") {
    fail("wrong_command", `${nodeId} is a finding: resolve it with \`gdd finding resolve\` so the resolution is recorded`, {
      node_id: nodeId, type: target.type, status: to,
    });
  }
  if (["success_criterion", "constraint", "goal"].includes(target.type)) {
    fail("wrong_command", `${nodeId} is a ${target.type}; retire it with \`gdd goal amend\` or \`gdd invalidate\``, {
      node_id: nodeId, type: target.type,
    });
  }
  /**
   * A source_change is a claim the close audit reads, so retiring one withdraws
   * an input to the behaviour-overlap check. That is a legitimate way to take
   * back a change recorded in error, and equally a way to drop a genuine path so
   * a binding behaviour is never surfaced — so it says why, on the event. The
   * same reasoning the evidence refusal above rests on, one step weaker: the act
   * stays available, but it cannot be silent.
   */
  const reason = one(context.flags, "reason", null);
  if (target.type === "source_change" && ["superseded", "invalidated"].includes(to) && (!reason || reason === true || !String(reason).trim())) {
    fail("missing_argument", `${nodeId} is a source change the close audit reads: retiring it withdraws a path from the behaviour-overlap check, so --reason is required`, {
      node_id: nodeId, status: to,
    });
  }
  tx.setStatus(nodeId, to);
  return tx.commit("node.status_changed", {
    node_id: nodeId,
    status: to,
    ...(reason && reason !== true ? { reason: String(reason).trim() } : {}),
  });
});

// governs: none
define("edge add", (context) => {
  const goalId = resolveGoalId(context);
  const tx = new GoalTx(context, goalId);
  const source = required(context.flags, "source");
  const target = required(context.flags, "target");
  const relation = required(context.flags, "relation");
  if (!tx.addEdge(source, target, relation)) fail("duplicate_edge", `edge already exists: ${source} -${relation}-> ${target}`);
  return tx.commit("edge.added", { source, target, relation });
});

// governs: B-ea3bdf61
define("edge remove", (context) => {
  const goalId = resolveGoalId(context);
  const tx = new GoalTx(context, goalId);
  const source = required(context.flags, "source");
  const target = required(context.flags, "target");
  const relation = oneOf(required(context.flags, "relation"), EDGE_TYPES, "--relation");
  if (relation === "depends_on") {
    fail("wrong_command", "depends_on edges enforce work dependency rules and cannot be removed directly with `gdd edge remove`; supersede or re-scope the work item instead", {
      source, target, relation,
    });
  }
  const index = tx.graph.edges.findIndex((edge) => edge.source === source && edge.target === target && edge.relation === relation);
  if (index < 0) fail("unknown_edge", `no such edge: ${source} -${relation}-> ${target}`);
  tx.graph.edges.splice(index, 1);
  tx.changes.push(`-edge ${source} -${relation}-> ${target}`);
  return tx.commit("edge.removed", { source, target, relation });
});

/* evidence -------------------------------------------------------------- */

/**
 * A certification carries proof an ordinary test-kind record does not: who did
 * the work and who actually answered (recorded, not verified, exactly as
 * --approved-by already is), a basis on a pass or a reproduction command on a
 * fail, and either a receipt tying the record to a real certify run or a
 * --manual admission the certifier was outside this tool. Returns the extra
 * attributes to store and, when a receipt was matched, the key to mark
 * consumed once the event actually commits - never before, so a crash between
 * the two cannot make a receipt read spent while the evidence was never
 * written.
 */
// governs: B-6b88b770
// governs: B-f0fa98ab, B-c268e6e9, B-81af7f1c, B-661e24d4, B-2509674a, B-5ee48c5d, B-26dbc5fd, B-a1038377, B-06085e4a, B-3b911357
function certificationEvidenceAttributes(context, goalId, subjectId, verdict, operationId) {
  const producer = one(context.flags, "producer");
  const certifier = one(context.flags, "certifier");
  if (!producer || producer === true || !String(producer).trim()) fail("missing_argument", "--producer is required for kind certification");
  if (!certifier || certifier === true || !String(certifier).trim()) fail("missing_argument", "--certifier is required for kind certification");
  const producerName = String(producer).trim();
  const certifierName = String(certifier).trim();

  const manualRaw = one(context.flags, "manual");
  if (manualRaw !== null && manualRaw !== true && manualRaw !== "true" && manualRaw !== "false") {
    fail("invalid_value", "--manual must be true or false", { value: manualRaw });
  }
  const manual = bool(context.flags, "manual");
  const approvedByGiven = one(context.flags, "approved-by");
  const hasApproval = Boolean(approvedByGiven && approvedByGiven !== true && String(approvedByGiven).trim());
  // The same layered lookup certify run uses, so a worktree certified through
  // the repository config needs a receipt exactly as a checkout file would.
  const reviewerConfigured = configuredReviewer(context) !== null;

  if (manual) {
    if (context.actor === true || !String(context.actor).trim()) {
      fail("invalid_value", "--actor must be a non-empty actor name on manual certification", { actor: context.actor });
    }
    if (producerName.toLowerCase() === certifierName.toLowerCase()) {
      fail("self_certification_refused", "--certifier must be distinct from --producer on manual certification", {
        producer: producerName,
        certifier: certifierName,
      });
    }
    // A dry run records no evidence, so there is no override or sign-off for
    // anybody to have authorized. An actually supplied blank name still refuses
    // so the preview enforces the same validation as a real run (B-c268e6e9).
    if (!hasApproval && !approvalExcusedByDryRun(context)) {
      if (reviewerConfigured) {
        fail("manual_requires_approval", "--manual with a reviewer configured requires --approved-by, authorizing the override", {});
      }
      fail("approval_required", "--manual requires --approved-by naming the person who authorized manual certification", {});
    }
    if (hasApproval && String(approvedByGiven).trim().toLowerCase() === String(context.actor).trim().toLowerCase()) {
      fail("self_approval_refused", "--approved-by must name a person distinct from --actor on manual certification", {
        approved_by: String(approvedByGiven).trim(),
        actor: context.actor,
      });
    }
  }
  if (!manual && !reviewerConfigured) {
    fail("missing_argument", "no reviewer is configured; evidence record --kind certification requires --manual", {});
  }

  let receiptKey = null;
  let certificationProvenance = null;
  let transcriptFingerprint = null;
  let sweepBatch;
  let outOfEnvelope = [];
  let gaps = [];
  let notes = [];
  let corrections = [];
  let routedGaps = [];
  if (!manual) {
    const given = one(context.flags, "transcript-fingerprint");
    if (!given || given === true) {
      fail("missing_argument", "--transcript-fingerprint is required when a reviewer is configured and --manual is not given");
    }
    transcriptFingerprint = String(given);
    if (!/^sha256:[0-9a-f]{64}$/.test(transcriptFingerprint)) {
      fail("invalid_value", "--transcript-fingerprint must be sha256: followed by 64 hex characters", { value: transcriptFingerprint });
    }
    receiptKey = `${goalId}:${subjectId}`;
    const receipt = recordableCertifyReceipt(context.workspace, receiptKey, readTimestamp(context.now));
    if (!receipt) {
      fail("receipt_not_found", `no live certify run receipt for ${receiptKey}; run \`gdd certify run\` first`, { key: receiptKey });
    }
    certificationProvenance = authenticateEffectiveReceipt(context, goalId, subjectId, receipt, operationId);
    routedGaps = boundCertificationGaps(context, goalId, receipt);
    // A sweep receipt names the batch it certifies; carried onto the evidence
    // so the work item stays bound to that one batch after the receipt
    // expires (`sweepBatchBoundTo`).
    sweepBatch = receipt.sweep_batch;
    // The reviewer's out-of-envelope notes outlive the receipt on the
    // evidence they came with, for goal.md and status to list.
    outOfEnvelope = Array.isArray(receipt.out_of_envelope) ? receipt.out_of_envelope : [];
    // A sweep batch states no input forms, so its receipt raises no scope
    // gap: the lines stay on the receipt and nothing is asked of a person.
    notes = Array.isArray(receipt.notes) ? receipt.notes.filter((line) => typeof line === "string" && line.trim()) : [];
    gaps = receipt.sweep_batch === undefined && Array.isArray(receipt.scope_gaps) ? receipt.scope_gaps.filter((line) => typeof line === "string" && line.trim()) : [];
    // A sweep batch carries no criteria, so its corrections stay on the receipt.
    corrections = receipt.sweep_batch === undefined ? boundCorrections(context, goalId, receipt, transcriptFingerprint) : [];
    if (receipt.transcript_fingerprint !== transcriptFingerprint) {
      fail("transcript_fingerprint_mismatch", "the supplied --transcript-fingerprint does not match the live receipt", { key: receiptKey });
    }
    if (receipt.consumed_by_operation_id && receipt.consumed_by_operation_id !== operationId) {
      fail("receipt_consumed", "this receipt was already consumed by a different operation", {
        key: receiptKey, consumed_by: receipt.consumed_by_operation_id,
      });
    }
    // The verdict recorded is the one the reviewer answered: read from the
    // receipt's own transcript, never from the flag alone. A transcript with
    // no verdict line supports no verdict at all.
    const answered = certificationProvenance?.effective_verdict ?? effectiveGapVerdict(reviewerVerdict(receipt.stdout), routedGaps);
    if (answered === null) {
      fail("no_verdict", `the reviewer's answer on ${receiptKey} carries no VERDICT line, so it supports no verdict; run \`gdd certify run\` again`, { key: receiptKey });
    }
    if (answered.toLowerCase() !== verdict) {
      fail("verdict_mismatch", `the reviewer answered VERDICT: ${answered}, not ${verdict}; record --verdict ${answered.toLowerCase()}`, { key: receiptKey, answered, given: verdict });
    }
  }

  let basis = null;
  let reproCommand = null;
  // A reviewer that judged an agent's amendment not to serve the outcome
  // cannot back a passing certification: the dispute goes to a person as a
  // material_intent_change decision instead (S6), so agent and certifier
  // never trade the same point back and forth.
  if (verdict === "pass" && receiptKey) {
    // The newest verdict on each amendment across every review of the goal,
    // so a dispute from a work review is not bypassed by a goal review that
    // said nothing about it.
    const disputed = [...latestAmendmentVerdicts(context, goalId).values()]
      .filter((item) => item.verdict === "DOES NOT SERVE")
      .map(({ at: _at, ...item }) => item);
    if (disputed.length) {
      fail("amendment_disputed", `the reviewer judged ${disputed.map((item) => item.event_id).join(", ")} not to serve the outcome; raise a material_intent_change decision naming each`, { disputed });
    }
  }
  if (verdict === "pass") {
    const given = one(context.flags, "basis");
    if (!given || given === true) fail("missing_argument", "--basis is required for a passing certification");
    basis = oneOf(given, ["verified", "unfalsified"], "--basis");
  } else {
    const given = one(context.flags, "repro-command");
    if (!given || given === true) fail("missing_argument", "--repro-command is required for a failing certification");
    reproCommand = String(given);
  }

  return {
    receiptKey,
    attributes: {
      producer: producerName,
      certifier: certifierName,
      diversity: producerName.toLowerCase() === certifierName.toLowerCase() ? "same" : "different",
      ...(basis ? { basis } : {}),
      ...(reproCommand ? { repro_command: reproCommand } : {}),
      // A manual certification names the commit it was recorded at, so close
      // can tell whether the code changed after the person judged it
      // (`enforceCertificationHead`); null outside git.
      ...(manual ? { manual: true, manual_head_commit: currentHead(context.workspace) || null } : { transcript_fingerprint: transcriptFingerprint }),
      ...(certificationProvenance ? { certification_provenance: certificationProvenance } : {}),
      ...(sweepBatch !== undefined ? { sweep_batch: sweepBatch } : {}),
      ...(outOfEnvelope.length ? { out_of_envelope: outOfEnvelope } : {}),
      ...(gaps.length ? { scope_gaps: gaps } : {}),
      ...(routedGaps.length ? { gaps: routedGaps } : {}),
      ...(notes.length ? { notes } : {}),
      ...(corrections.length ? { wording_corrections: corrections } : {}),
      // Recorded whenever given, not only on the override path, so a reader
      // never has to infer "was this authorized" from whether a reviewer
      // happened to be configured at the time.
      ...(hasApproval ? { approved_by: String(approvedByGiven).trim() } : {}),
    },
  };
}

/** The answered round authenticates gaps even for legacy sweep receipts. */
// governs: B-6b88b770
function boundCertificationGaps(context, goalId, receipt) {
  const answered = loadEvents(paths.goalEvents(context.workspace, goalId)).events.findLast(event => event.type === "certification.answered"
    && event.payload.transcript_fingerprint === receipt.transcript_fingerprint);
  const gaps = answered?.payload.gaps || [];
  if (fingerprint(receipt.gaps || []) !== fingerprint(gaps)) fail("receipt_tampered", "Certification gaps differ from the recorded round");
  return gaps;
}

/** Historical and sweep receipts retain their verdict-line contract. New receipts cannot downgrade to it. */
// governs: B-a1038377, B-e9f7a55d
function authenticateEffectiveReceipt(context, goalId, subject, receipt, operationId) {
  const tx = new GoalTx(context, goalId);
  const issued = tx.events.findLast(event => event.type === "certification.receipted" && event.payload.subject_id === subject
    && event.payload.provenance.transcript_fingerprint === receipt.transcript_fingerprint);
  const assessed = tx.events.some(event => ["certification.reviewed", "certification.assessed"].includes(event.type) && event.payload.subject_id === subject);
  if (!issued && !assessed && receipt.protocol === undefined) return null;
  if (!issued || receipt.protocol !== "gdd-certification/1" || issued.payload.receipt_fingerprint !== effectiveReceiptFingerprint(receipt)) {
    fail("receipt_tampered", "The receipt does not match its controller-owned effective verdict", { subject_id: subject });
  }
  const consumed = tx.events.find(event => event.type === "evidence.recorded" && tx.node(event.payload.node_id, { required: false })?.attributes.certification_provenance?.receipt_event_id === issued.id);
  if (consumed && consumed.operation_id !== operationId) fail("receipt_consumed", "This effective receipt already supplied certification evidence", { consumed_by: consumed.operation_id });
  const { provenance, bindings, decisions } = issued.payload;
  if (!["PASS", "FAIL"].includes(provenance.effective_verdict)) fail("no_verdict", "This receipt has no completed effective verdict");
  if (provenance.code_fingerprint !== reviewCodeState(context) || provenance.contract_fingerprint !== reviewContract(context, tx.goal)
    || !currentAdjudicationBindings(tx, receipt.assessment.request.finding_ids, bindings)
    || decisions.some(row => fingerprint(tx.node(row.id).attributes) !== row.fingerprint)) {
    fail("review_stale", "Reviewed code, promises, adjudications or decisions changed; current certification is required", { subject_id: subject });
  }
  if (provenance.effective_verdict === "PASS" && (requiredRepairs(tx.graph, subject === goalId ? null : subject).some(row => !row.ready
      || tx.node(row.work.attributes.required_repair.finding_id).attributes.independent_assessment?.repair_evidence_id !== row.evidence?.id)
    || tx.nodesOfType("decision").some(node => node.status === "pending" && node.attributes.ignore_disagreement
      && (subject === goalId || node.attributes.ignore_disagreement.subject_id === subject)))) {
    fail("review_stale", "An outstanding decision or required repair prevents passing certification", { subject_id: subject });
  }
  if (provenance.effective_verdict === "PASS") {
    const scope = new Set(subject === goalId ? tx.graph.nodes.map(node => node.id) : [subject, ...receipt.assessment.request.check_ids]);
    for (const row of requiredRepairs(tx.graph, subject === goalId ? null : subject)) scope.add(row.work.id);
    if (pendingAdjudications(tx.graph).some(node => scope.has(node.attributes.subject_id))
      || unsettledCertificationReview(tx, scope, subject)) {
      fail("review_stale", "An unsettled or failing scoped review prevents passing certification", { subject_id: subject });
    }
  }
  return { ...provenance, receipt_event_id: issued.id, receipt_fingerprint: issued.payload.receipt_fingerprint };
}

/** The answers a scope-gap decision offers, the first leaving the scope as stated. */
// governs: B-1f2cb8d1
const SCOPE_GAP_OPTIONS = ["The scope stands as stated", "Widen the scope", "File it for later"];

/**
 * One pending `material_intent_change` decision per scope gap the reviewer
 * listed, opened routed to assessment so the goal stays active: the scope
 * stands, the scope is widened, or the wider scope is filed for later. A gap already
 * raised on this goal, by its exact text, is not raised again, so a later
 * round repeating it asks nothing twice. A gap never changes the verdict.
 */
// governs: B-1f2cb8d1, B-df5a75f5
function raiseScopeGapDecisions(tx, evidenceId, gaps) {
  if (!Array.isArray(gaps) || !gaps.length) return [];
  const asked = new Set(tx.graph.nodes.filter((node) => node.type === "decision" && typeof node.attributes?.scope_gap === "string")
    .map((node) => canonicalDecisionKey("scope_gap", node.attributes.scope_gap)));
  const raised = [];
  for (const gap of gaps) {
    const key = canonicalDecisionKey("scope_gap", gap);
    if (asked.has(key)) continue;
    asked.add(key);
    const question = `The certifier listed a scope gap: "${gap}". Does the scope the goal's Input forms state stand?`;
    const decision = tx.addNode("decision", question, {
      status: "pending",
      attributes: {
        question, trigger: "material_intent_change", options: [...SCOPE_GAP_OPTIONS], recommendation: null, choice: null, routing: "assessment",
        scope_gap: gap, evidence_id: evidenceId,
      },
    });
    raised.push(decision.id);
  }
  return raised;
}

/**
 * The wording corrections a round's evidence may carry, never read from the
 * receipt's stored list: re-read from the reviewer's stdout, as the verdict
 * is, and bound through the `certification.answered` event for that
 * transcript, whose `stdout_fingerprint` the stdout must match and whose
 * `wording_read` supplies each correction's `as_it_stands` and round. A
 * receipt edited to list another correction, or to hold other stdout,
 * refuses `receipt_tampered`.
 */
// governs: B-5ee48c5d, B-08aedf05
function boundCorrections(context, goalId, receipt, transcriptFingerprint) {
  // V1 callers authenticate the entire receipt against canonical state first.
  if (receipt.protocol === "gdd-certification/1") return receipt.wording_corrections || [];
  const listed = wordingCorrections(receipt.stdout);
  if (!listed.length) return [];
  const loaded = loadEvents(paths.goalEvents(context.workspace, goalId));
  const answered = loaded.events.filter((event) => event.type === "certification.answered" && event.payload?.transcript_fingerprint === transcriptFingerprint).at(-1);
  if (!answered?.payload?.wording_read || answered.payload.stdout_fingerprint !== `sha256:${fingerprint({ stdout: receipt.stdout })}`) {
    fail("receipt_tampered", `the receipt's stdout does not match the round the reviewer answered; run \`gdd certify run\` again`, { transcript_fingerprint: transcriptFingerprint });
  }
  const read = answered.payload.wording_read;
  return listed.map((item) => ({
    ...item, as_it_stands: item.readable && Object.hasOwn(read, item.subject_id) ? read[item.subject_id] : null, round: answered.payload.round,
  }));
}

/** The answers a wording-correction decision offers, the first leaving the wording as it stands. */

/**
 * One pending `material_intent_change` decision per wording correction a
 * person must answer: one marked changes meaning, one not in the stated form
 * (shown as written), and one naming the outcome, a preservation constraint
 * or an item the goal does not carry. Each opens routed to assessment, so
 * the goal stays active. A correction already raised on this goal, by its exact text, is
 * not raised again. A correction never changes the verdict.
 */
// governs: B-5ee48c5d
function existingWordingDecisionKey(node) {
  const stored = node.attributes?.correction;
  if (stored?.subject_id && typeof stored?.proposed === "string") {
    return canonicalDecisionKey("wording_correction", {
      text: node.attributes.wording_correction,
      subject_id: stored.subject_id,
      proposed: stored.proposed,
    });
  }
  const parsed = wordingCorrectionLine(node.attributes.wording_correction);
  return canonicalDecisionKey("wording_correction", {
    text: node.attributes.wording_correction,
    subject_id: parsed.subject_id,
    proposed: parsed.proposed,
  });
}

// governs: B-5ee48c5d, B-df5a75f5
function raiseWordingCorrectionDecisions(tx, evidenceId, corrections) {
  if (!Array.isArray(corrections) || !corrections.length) return [];
  const asked = new Set(tx.graph.nodes.filter((node) => node.type === "decision" && typeof node.attributes?.wording_correction === "string")
    .map(existingWordingDecisionKey));
  const raised = [];
  for (const correction of corrections) {
    const key = canonicalDecisionKey("wording_correction", correction);
    if (correctionAppliable(tx.goal, correction) || asked.has(key)) continue;
    asked.add(key);
    const why = !correction.readable ? "in a form the controller does not read, shown as written"
      : correction.mark === "changes meaning" ? "marked as changing meaning"
        : "on wording only a person changes";
    const question = `The certifier listed a wording correction ${why}: "${correction.text}". Should the wording change?`;
    const decision = tx.addNode("decision", question, {
      status: "pending",
      attributes: {
        question, trigger: "material_intent_change", options: [...WORDING_CORRECTION_OPTIONS], recommendation: null, choice: null, routing: "assessment",
        wording_correction: correction.text, evidence_id: evidenceId,
        ...(correction.readable && typeof correction.proposed === "string"
          ? { correction: { subject_id: correction.subject_id, proposed: correction.proposed, as_it_stands: correction.as_it_stands ?? null } }
          : {}),
      },
    });
    raised.push(decision.id);
  }
  return raised;
}

// governs: B-2c90608e, B-0d07c8d5, B-e9f7a55d
function validateEvidenceSubject(tx, goalId, subjectId, verdict) {
  const subject = tx.node(subjectId);
  if (subject.type === "evidence") fail("invalid_subject", "evidence cannot verify other evidence", { node_id: subjectId });
  if (verdict === "pass" && subject.attributes?.required_repair
    && !requiredRepairs(tx.graph).some(row => row.work.id === subjectId && ["done", "verified"].includes(subject.status) && row.changed)) {
    fail("repair_incomplete", "Passing repair evidence requires completed work and its recorded change");
  }
  // Passing evidence on started work would skip work done and the close rules it runs.
  if (verdict === "pass" && subject.type === "work_item" && subject.status === "active") {
    fail("work_not_done", `${subjectId} is still active: record the work with work done before passing evidence`, {
      node_id: subjectId, status: subject.status,
      remedy: `./gdd work done --goal ${goalId} --node ${subjectId} --changed <path>`,
    });
  }
  return subject;
}

// governs: B-951317f9, B-27287810, B-2c90608e
function resolvePreservationTargets(context, tx, goalId) {
  const nodeMap = new Map(tx.graph.nodes.map((node) => [node.id, node]));
  const targets = [];
  for (const constraint of tx.goal.constraints || []) {
    if (typeof constraint.behavior_id !== "string") continue;
    const behaviorId = constraint.behavior_id;
    const behaviorPath = paths.behavior(context.workspace, behaviorId);
    if (!existsSync(behaviorPath)) {
      fail("constraint_wording_stale", `preserved behavior ${behaviorId} on ${constraint.id} is missing from the catalog`, {
        goal_id: goalId, constraint_id: constraint.id, behavior_id: behaviorId,
      });
    }
    const readFailure = behaviorReadFailure(context.workspace, behaviorId);
    if (readFailure) {
      fail("behavior_state_unreadable", `preserved behavior ${behaviorId} at ${readFailure.path} could not be read`, {
        goal_id: goalId, constraint_id: constraint.id, behavior_id: behaviorId, behaviors: [readFailure],
      });
    }
    const behavior = readBehavior(context.workspace, behaviorId);
    if (behavior.status !== "active") {
      fail("constraint_wording_stale", `preserved behavior ${behaviorId} on ${constraint.id} is ${behavior.status}`, {
        goal_id: goalId, constraint_id: constraint.id, behavior_id: behaviorId, status: behavior.status,
      });
    }
    const newest = latestCurrentEvidence(constraint.id, tx.graph.nodes, nodeMap, tx.graph.edges);
    const form = preservationDigestForm(constraint.id, tx.graph.nodes, nodeMap, tx.graph.edges);
    const checkDigest = workingTreeDeclarationsDigest(context.workspace, behavior, form ?? "normalized");
    let digest;
    if (checkDigest === undefined) {
      if (newest?.attributes?.verdict === "pass"
        && !Object.hasOwn(newest.attributes || {}, "declarations_digest")) {
        continue;
      }
      digest = undefined;
    } else if (form === null) {
      if (newest?.attributes?.verdict === "pass"
        && newest.attributes.declarations_digest === null
        && newest.attributes.digest_subject === "none"
        && checkDigest === null) {
        continue;
      }
      digest = checkDigest;
    } else {
      if (newest?.attributes?.verdict === "pass"
        && typeof checkDigest === "string"
        && newest.attributes.declarations_digest === checkDigest) {
        continue;
      }
      digest = form === "normalized" ? checkDigest : workingTreeDeclarationsDigest(context.workspace, behavior, "normalized");
    }
    targets.push({ id: constraint.id, subject: tx.node(constraint.id), behavior, digest });
  }
  return targets;
}

// governs: B-2c90608e
function replayedEvidenceResult(tx, operationId, plural) {
  const existing = tx.events.findLast((event) => event.operation_id === operationId);
  const existingPayload = existing?.type === "evidence.recorded" ? existing.payload || {} : {};
  const committed = tx.commit("evidence.recorded", existingPayload);
  if (!plural) return committed;
  const nodeIds = Array.isArray(existingPayload.node_ids) ? existingPayload.node_ids
    : existingPayload.node_id ? [existingPayload.node_id] : [];
  const subjectIds = Array.isArray(existingPayload.subject_ids) ? existingPayload.subject_ids
    : existingPayload.subject_id ? [existingPayload.subject_id] : [];
  const findingIds = Array.isArray(existingPayload.finding_ids) ? existingPayload.finding_ids
    : existingPayload.finding_id ? [existingPayload.finding_id] : [];
  const refreshedIds = Array.isArray(existingPayload.refreshed) ? existingPayload.refreshed : [];
  return {
    ...committed,
    node_ids: nodeIds,
    subject_ids: subjectIds,
    ...(findingIds.length ? { finding_ids: findingIds } : {}),
    ...(refreshedIds.length ? { refreshed: refreshedIds } : {}),
  };
}

// governs: B-6b88b770, B-68fdf4ef
// governs: B-e58b8f35, B-0d07c8d5
// governs: B-b9d90901, B-f0fa98ab, B-a7825910, B-9af66546, B-1f2cb8d1, B-2509674a, B-b28d848c, B-5ee48c5d, B-e9f7a55d, B-951317f9, B-27287810, B-2c90608e
define("evidence record", (context) => {
  const explicitSubjects = many(context.flags, "subject");
  if (explicitSubjects.some((id) => id === "")) fail("missing_argument", "every --subject needs a value", { flag: "subject" });
  const refreshRaw = one(context.flags, "refresh-preservation", null, true);
  if (refreshRaw !== null && refreshRaw !== true && refreshRaw !== "true" && refreshRaw !== "false") {
    fail("invalid_value", "--refresh-preservation takes no value or true/false", { flag: "refresh-preservation", value: String(refreshRaw) });
  }
  const refreshPreservation = bool(context.flags, "refresh-preservation");
  if (refreshPreservation && explicitSubjects.length) {
    fail("invalid_value", "give --subject or --refresh-preservation, not both");
  }
  if (!refreshPreservation && !explicitSubjects.length) {
    fail("missing_argument", "--subject or --refresh-preservation is required", { flag: "subject" });
  }
  const seenSubjects = new Set();
  for (const id of explicitSubjects) {
    if (seenSubjects.has(id)) fail("invalid_value", `duplicate --subject: ${id}`, { flag: "subject", subject_id: id });
    seenSubjects.add(id);
  }
  const requestedKind = required(context.flags, "kind");
  if (requestedKind === "test_run") fail("controller_owned_kind", "test_run evidence is recorded only by gdd test run", { kind: requestedKind });
  const kind = oneOf(requestedKind, EVIDENCE_KINDS, "--kind");
  const verdict = oneOf(one(context.flags, "verdict", "pass"), ["pass", "fail"], "--verdict");
  if (refreshPreservation && verdict !== "pass") {
    fail("invalid_value", "--refresh-preservation requires --verdict pass", { flag: "verdict", verdict });
  }
  if (refreshPreservation && kind === "certification") {
    fail("invalid_value", "--refresh-preservation cannot be combined with --kind certification", { flag: "kind", kind });
  }
  if (kind === "certification" && explicitSubjects.length > 1) {
    fail("invalid_value", "--kind certification accepts only one --subject", { flag: "kind", kind, subjects: explicitSubjects });
  }
  const title = one(context.flags, "title");
  if (title !== null && title !== true && explicitSubjects.length > 1) {
    fail("invalid_value", "--title cannot be combined with multiple --subject flags", { flag: "title", subjects: explicitSubjects });
  }
  // Read before a receipt is, so a refused summary leaves certification state as it was.
  const summary = observationText(required(context.flags, "summary"), "--summary");
  // `digest_subject` says a preservation digest had no subject; only this command writes it.
  const extra = attributesFrom(context.flags, "attr", [...OWNED_ATTRIBUTES.evidence, "digest_subject"]);
  const refs = many(context.flags, "reference");

  const goalId = resolveGoalId(context);
  const tx = new GoalTx(context, goalId);
  try {
    // A replay is the identical operation the last event already recorded, so
    // it must not re-validate against receipt state or refreshed preservation
    // digests that have since moved on.
    const { operationId, replayed } = replayCheck(context, tx.events);
    if (replayed) {
      return replayedEvidenceResult(tx, operationId, refreshPreservation || explicitSubjects.length > 1);
    }

    const targets = refreshPreservation
      ? resolvePreservationTargets(context, tx, goalId)
      : explicitSubjects.map((id) => ({ id, subject: validateEvidenceSubject(tx, goalId, id, verdict) }));

    if (refreshPreservation) {
      if (["cancelled", "migrated"].includes(tx.startedStatus)) {
        fail("goal_immutable", `${goalId} is ${tx.startedStatus}; its graph cannot change`, {
          goal_id: goalId, status: tx.startedStatus, event_type: "evidence.recorded",
        });
      }
      if (!targets.length) {
        return {
          ok: true,
          command: "evidence record",
          goal_id: goalId,
          ...(context.dryRun ? { dry_run: true } : {}),
          applied: false,
          changes: [],
          refreshed: [],
          node_ids: [],
          subject_ids: [],
        };
      }
      if (title !== null && title !== true && targets.length > 1) {
        fail("invalid_value", "--title cannot be combined with multiple subjects", { flag: "title", subject_ids: targets.map((t) => t.id) });
      }
      for (const target of targets) validateEvidenceSubject(tx, goalId, target.id, verdict);
    } else {
      for (const target of targets) {
        const preserved = target.subject.type === "constraint" && typeof target.subject.attributes?.behavior_id === "string"
          ? readBehavior(context.workspace, target.subject.attributes.behavior_id) : null;
        target.behavior = preserved;
        target.digest = preserved ? workingTreeDeclarationsDigest(context.workspace, preserved) : undefined;
      }
    }

    if (!refreshPreservation && targets.length === 1) {
      const [{ id: subjectId, subject, digest }] = targets;
      const certification = kind === "certification"
        ? certificationEvidenceAttributes(context, goalId, subjectId, verdict, operationId)
        : null;
      const attributes = {
        ...extra,
        kind,
        verdict,
        subject_id: subjectId,
        fingerprint: fingerprint(subject.attributes || {}),
        summary,
        references: refs,
        admissible: true,
        ...(typeof digest === "string" ? { declarations_digest: digest }
          : digest === null ? { declarations_digest: null, digest_subject: "none" } : {}),
        ...(certification ? certification.attributes : {}),
      };
      const node = tx.addNode("evidence", title && title !== true ? title : `${kind} ${verdict} for ${subjectId}`, {
        status: "verified",
        attributes,
      });
      tx.addEdge(node.id, subjectId, "verifies");

      // A verdict moves the subject; nothing else in the system may set these.
      // The goal node mirrors goal.json and is moved only by the goal commands.
      if (!["finding", "decision", "goal"].includes(subject.type)) {
        tx.setStatus(subjectId, verdict === "pass" ? "verified" : "failed");
      }

      // A failure is not just a status: it is a problem someone has to close out.
      // Raising the finding here means a contradicted claim cannot be left silent.
      const payload = { node_id: node.id, subject_id: subjectId, kind, verdict };
      const raised = [...raiseScopeGapDecisions(tx, node.id, attributes.scope_gaps), ...raiseWordingCorrectionDecisions(tx, node.id, attributes.wording_corrections)];
      if (raised.length) payload.decision_ids = raised;
      const gapFindings = (attributes.gaps || []).filter(gap => !gap.resolved_by).map(gap => {
        const gapSummary = `${gap.unreadable ? "gap_owner_unreadable: " : ""}${gap.text}\nTime matters here: do not spend time that can be avoided, and the earlier a correct result is obtained, the better.`;
        const finding = tx.addNode("finding", `Certification gap for ${subjectId}`, { status: "blocked", attributes: {
          classification: "certification_failure", summary: gapSummary, owner: gap.owner, certification_gap: gap,
          subject_id: subjectId, evidence_id: node.id, blocking: true, affected_node_ids: [subjectId],
          blocking_claim: controllerBlockingClaim(context, "evidence record: a certification gap leaves its subject without passing certification", true),
        } });
        tx.addEdge(subjectId, finding.id, "blocked_by");
        tx.blockGoal();
        return finding.id;
      });
      if (gapFindings.length) payload.finding_ids = gapFindings;
      if (verdict === "fail" && !gapFindings.length) {
        const finding = tx.addNode("finding", `${kind} failure for ${subjectId}`, {
          status: "blocked",
          attributes: {
            classification: kind === "certification" ? "certification_failure" : "verification_failure",
            summary: attributes.summary,
            subject_id: subjectId,
            evidence_id: node.id,
            blocking: true,
            affected_node_ids: [subjectId],
            blocking_claim: controllerBlockingClaim(context, "evidence record: failing evidence blocks the subject it was recorded against", true),
          },
        });
        tx.addEdge(subjectId, finding.id, "blocked_by");
        tx.blockGoal();
        payload.finding_id = finding.id;
      }
      const committed = tx.commit("evidence.recorded", payload);
      // Consumption is recorded only once the event has durably committed - a
      // crash before this point leaves the receipt live and the retry safe; the
      // narrow gap this still leaves (event committed, receipt not yet marked) is
      // named in the plan as accepted, not solved here.
      if (certification?.receiptKey && committed.applied) {
        const receipts = readCertifyReceipts(context.workspace);
        if (receipts[certification.receiptKey]) {
          receipts[certification.receiptKey].consumed_by_operation_id = committed.operation_id;
          writeCertificationRecord(context, paths.certifyReceipts(context.workspace), receipts);
        }
      }
      return committed;
    }

    const nodeIds = [];
    const subjectIds = [];
    const findingIds = [];
    const refreshedIds = refreshPreservation ? targets.map((t) => t.id) : [];
    for (const { id: subjectId, subject, digest } of targets) {
      const attributes = {
        ...extra,
        kind,
        verdict,
        subject_id: subjectId,
        fingerprint: fingerprint(subject.attributes || {}),
        summary,
        references: refs,
        admissible: true,
        ...(typeof digest === "string" ? { declarations_digest: digest }
          : digest === null ? { declarations_digest: null, digest_subject: "none" } : {}),
      };
      const nodeTitle = targets.length === 1 && title && title !== true ? title : `${kind} ${verdict} for ${subjectId}`;
      const node = tx.addNode("evidence", nodeTitle, { status: "verified", attributes });
      tx.addEdge(node.id, subjectId, "verifies");
      if (!["finding", "decision", "goal"].includes(subject.type)) {
        tx.setStatus(subjectId, verdict === "pass" ? "verified" : "failed");
      }
      nodeIds.push(node.id);
      subjectIds.push(subjectId);
      if (verdict === "fail") {
        const finding = tx.addNode("finding", `${kind} failure for ${subjectId}`, {
          status: "blocked",
          attributes: {
            classification: "verification_failure",
            summary: attributes.summary,
            subject_id: subjectId,
            evidence_id: node.id,
            blocking: true,
            affected_node_ids: [subjectId],
            blocking_claim: controllerBlockingClaim(context, "evidence record: failing evidence blocks the subject it was recorded against", true),
          },
        });
        tx.addEdge(subjectId, finding.id, "blocked_by");
        tx.blockGoal();
        findingIds.push(finding.id);
      }
    }

    const payload = {
      node_id: nodeIds[0],
      subject_id: subjectIds[0],
      node_ids: nodeIds,
      subject_ids: subjectIds,
      kind,
      verdict,
      ...(findingIds.length ? { finding_ids: findingIds } : {}),
      ...(refreshedIds.length ? { refreshed: refreshedIds } : {}),
    };
    const committed = tx.commit("evidence.recorded", payload);
    return {
      ...committed,
      ...(context.dryRun ? {
        command: "evidence record",
        subjects: targets.map((t) => ({
          subject_id: t.id,
          type: t.subject.type,
          ...(t.behavior ? { behavior_id: t.behavior.id } : {}),
          ...(typeof t.digest === "string" ? { declarations_digest: t.digest }
            : t.digest === null ? { declarations_digest: null, digest_subject: "none" } : {}),
        })),
      } : {}),
      kind,
      verdict,
      node_ids: nodeIds,
      subject_ids: subjectIds,
      ...(findingIds.length ? { finding_ids: findingIds } : {}),
      ...(refreshedIds.length ? { refreshed: refreshedIds } : {}),
    };
  } finally {
    if (context.retainGoalWriteLocks !== true) unlockGoalWrite(goalId);
  }
});

// governs: B-34e19c34
define("evidence inadmissible", (context) => {
  const goalId = resolveGoalId(context);
  const tx = new GoalTx(context, goalId);
  const nodeId = required(context.flags, "node");
  const node = tx.node(nodeId);
  if (node.type !== "evidence") fail("wrong_node_type", `${nodeId} is a ${node.type}, not evidence`);
  const reason = String(required(context.flags, "reason"));
  // The reason lives on the node, not only the event: render.mjs's evidence
  // section reads attributes.inadmissible_reason to print "Ruled
  // inadmissible: ..." in goal.md, the surface CLAUDE.md tells a reader to
  // consult - a reason recorded only on the event stream never reaches it.
  node.attributes = { ...node.attributes, admissible: false, inadmissible_reason: reason };
  node.updated_at = context.now;
  tx.changes.push(`~node ${nodeId} admissible -> false`);
  return tx.commit("evidence.rejected", { node_id: nodeId, reason });
});

/* findings and decisions ------------------------------------------------ */

// governs: B-9d1b5da9
define("invalidate", (context) => {
  const goalId = resolveGoalId(context);
  const tx = new GoalTx(context, goalId);
  const nodeId = required(context.flags, "node");
  const reason = String(required(context.flags, "reason"));
  const affected = [nodeId, ...tx.dependents(nodeId)];
  const invalidated = [];
  const retired = [];
  for (const id of affected) {
    const node = tx.node(id);
    if (["invalidated", "superseded", "waived", "rejected"].includes(node.status)) continue;
    // Evidence is never revived: a premise change retires it, and a fresh
    // measurement has to be recorded instead. Retiring it rather than
    // invalidating it keeps the closure predicate satisfiable.
    if (node.type === "evidence") {
      node.attributes = { ...node.attributes, admissible: false };
      tx.setStatus(id, "superseded");
      retired.push(id);
      continue;
    }
    if (!transitionAllowed(transitionsFor(node.type), node.status, "invalidated")) continue;
    tx.setStatus(id, "invalidated");
    invalidated.push(id);
  }
  if (!invalidated.length && !retired.length) {
    fail("no_change", `${nodeId} is already terminal; nothing was invalidated`, { node_id: nodeId });
  }
  const finding = tx.addNode("finding", `Invalidated by change to ${nodeId}: ${reason}`, {
    status: "pending",
    attributes: {
      classification: "upstream_invalidation",
      blocking: true,
      summary: reason,
      subject_id: nodeId,
      affected_node_ids: invalidated,
      blocking_claim: controllerBlockingClaim(context, "invalidate: claims resting on a changed node block until they are rechecked", true),
    },
  });
  for (const id of invalidated) tx.addEdge(id, finding.id, "blocked_by");
  tx.blockGoal();
  return tx.commit("node.invalidated", { node_id: nodeId, reason, invalidated, retired_evidence: retired, finding_id: finding.id });
});

// governs: B-b28d848c, B-c5d4f6f1
define("revalidate", (context) => {
  const goalId = resolveGoalId(context);
  const tx = new GoalTx(context, goalId);
  // Written as the resolution of every upstream-invalidation finding it closes.
  const justification = observationText(required(context.flags, "justification"), "--justification");
  const explicit = many(context.flags, "node");
  const targets = explicit.length
    ? explicit
    : tx.graph.nodes.filter((node) => node.status === "invalidated").map((node) => node.id);
  if (!targets.length) fail("no_change", "nothing is invalidated");
  const restored = [];
  for (const id of targets) {
    const node = tx.node(id);
    if (node.type === "evidence") {
      if (!explicit.includes(id)) continue;
      fail("evidence_not_revalidatable", `${id} is evidence; record fresh evidence instead of revalidating it`, { node_id: id });
    }
    if (node.status !== "invalidated") continue;
    tx.setStatus(id, node.type === "work_item" ? "ready" : "pending");
    restored.push(id);
  }
  if (!restored.length) fail("no_change", "none of the named nodes are invalidated");
  // Close the upstream-invalidation findings that referenced these nodes.
  const closed = [];
  for (const node of tx.nodesOfType("finding")) {
    if (node.attributes?.classification !== "upstream_invalidation" || FINDING_CLOSED.includes(node.status)) continue;
    const affected = node.attributes?.affected_node_ids || [];
    if (!affected.length || affected.every((id) => {
      const current = tx.node(id, { required: false });
      return !current || current.status !== "invalidated";
    })) {
      node.attributes = { ...node.attributes, resolution: justification };
      tx.setStatus(node.id, "resolved");
      closed.push(node.id);
    }
  }
  for (let index = tx.graph.edges.length - 1; index >= 0; index -= 1) {
    const edge = tx.graph.edges[index];
    if (edge.relation === "blocked_by" && closed.includes(edge.target)) {
      tx.graph.edges.splice(index, 1);
      tx.changes.push(`-edge ${edge.source} -blocked_by-> ${edge.target}`);
    }
  }
  tx.releaseBlock();
  return tx.commit("node.revalidated", { revalidated: restored, resolved_findings: closed, justification });
});

/* legacy migration ------------------------------------------------------ */

// governs: B-ec06ee18
define("migrate seal", (context) => {
  const ledgerPath = paths.ledger(context.workspace);
  if (existsSync(ledgerPath)) fail("migration_sealed", "the migration ledger already exists", { ledger: ledgerPath });
  const root = one(context.flags, "source-root", null);
  const entries = [];
  for (const goalId of listGoals(context.workspace)) {
    const goal = readJson(paths.goal(context.workspace, goalId));
    if (!goal.legacy) continue;
    entries.push({ source: goal.legacy.source, goal_id: goalId, status: goal.status, imported_at: goal.legacy.imported_at });
  }
  if (!entries.length) fail("nothing_to_seal", "no goal carries a legacy source; import the legacy tree first");
  const ledger = {
    schema_version: "1.0",
    source_root: root && root !== true ? String(root) : "project/releases",
    sealed_at: context.now,
    sealed_by: context.actor,
    entries: entries.sort((left, right) => left.goal_id.localeCompare(right.goal_id)),
  };
  const changes = entries.map((entry) => `ledger ${entry.source} -> ${entry.goal_id} (${entry.status})`);
  if (context.dryRun) return { ok: true, command: "migrate seal", applied: false, dry_run: true, changes, ledger };
  writeJsonAtomic(ledgerPath, ledger);
  return { ok: true, command: "migrate seal", applied: true, changes, ledger };
});

/**
 * Read-only report on every stored `declarations_digest` across the goals (or
 * the one `--goal` names): one row per evidence node carrying one, with its
 * goal, evidence id and behavior, the form its tag names (`legacy`,
 * `normalized`, or `unknown` for a tag outside `DIGEST_FORMS` or a value that
 * is not a string), and whether its sha256 equals the one HEAD's anchored code
 * gives under the legacy and under the normalized computation (`yes`/`no`).
 * A row says `unknown` for both, with a `reason`, where no comparison can be
 * made: an unrecognized stored form (nothing is guessed for it), a subject
 * that binds no behavior, a behavior with no record, or no commit at HEAD.
 * Close compares each stored digest under its own form, so no record needs
 * rewriting: without `--dry-run` the same report is returned with
 * `applied: false`, and neither mode writes a file or appends an event.
 */
// governs: B-1d1bd264
define("migrate digests", (context) => {
  const explicit = one(context.flags, "goal");
  const goalIds = explicit && explicit !== true ? [resolveGoal(context, explicit)] : listGoals(context.workspace);
  const head = currentHead(context.workspace);
  let headFiles = null;
  const headDigests = new Map();
  const headDigestsOf = (behaviorId) => {
    if (!headDigests.has(behaviorId)) {
      const behavior = readBehavior(context.workspace, behaviorId);
      headFiles ??= filesAtCommit(context.workspace, head);
      headDigests.set(behaviorId, Object.fromEntries(Object.keys(DIGEST_FORMS).map((form) => [form,
        headDeclarationsDigest(context.workspace, behavior, head, headFiles, form)?.slice(DIGEST_FORMS[form].length) ?? null])));
    }
    return headDigests.get(behaviorId);
  };
  const rows = [];
  for (const goalId of goalIds) {
    const graphPath = paths.graph(context.workspace, goalId);
    if (!existsSync(graphPath)) continue;
    const graph = readJson(graphPath);
    const nodeMap = new Map(graph.nodes.map((node) => [node.id, node]));
    for (const node of graph.nodes) {
      if (node.type !== "evidence" || !Object.hasOwn(node.attributes || {}, "declarations_digest")) continue;
      const stored = node.attributes.declarations_digest;
      const behaviorId = nodeMap.get(node.attributes.subject_id)?.attributes?.behavior_id;
      const form = digestFormOf(stored);
      const row = { goal_id: goalId, evidence_id: node.id, behavior_id: typeof behaviorId === "string" ? behaviorId : null,
        stored_form: form ?? "unknown", current_legacy: "unknown", current_normalized: "unknown" };
      const reason = form === null ? "stored_form_unknown"
        : row.behavior_id === null ? "subject_binds_no_behavior"
        : !existsSync(paths.behavior(context.workspace, row.behavior_id)) ? "behavior_missing"
        : !head ? "no_head" : null;
      if (reason) row.reason = reason;
      else {
        const hex = stored.slice(DIGEST_FORMS[form].length);
        const digests = headDigestsOf(row.behavior_id);
        row.current_legacy = digests.legacy === hex ? "yes" : "no";
        row.current_normalized = digests.normalized === hex ? "yes" : "no";
      }
      rows.push(row);
    }
  }
  rows.sort((a, b) => a.goal_id.localeCompare(b.goal_id) || a.evidence_id.localeCompare(b.evidence_id));
  return {
    ok: true, command: "migrate digests", applied: false, ...(context.dryRun ? { dry_run: true } : {}), head, rows,
    message: "Nothing needs rewriting: close compares each stored digest under the form its tag names, so legacy sha256: records stay readable as they are.",
  };
});

/**
 * Rewrite a goal's event log with every legacy proposal.assessed request record in the slim
 * fingerprinted form, recording the size and sha256 of what each one lost. Every line the route
 * does not rewrite keeps the exact bytes it was read with, whatever its spacing or line ending,
 * no event is appended, and a second run changes nothing.
 */
// governs: B-dec26288
define("goal compact", (context) => {
  const goalId = resolveGoalId(context);
  lockGoalWrite(context, goalId);
  const path = paths.goalEvents(context.workspace, goalId);
  const raw = existsSync(path) ? readFileSync(path, "utf8") : "";
  const before = Buffer.byteLength(raw);
  const trailing = raw.endsWith("\n");
  const rawLines = raw.length ? raw.replace(/\n$/, "").split("\n") : [];
  const changed = [];
  const earlier = new Map();
  let events = 0;
  const lines = rawLines.map((line, index) => {
    if (!line.trim()) return line;
    events += 1;
    let event;
    try {
      event = JSON.parse(line);
    } catch (error) {
      fail("unreadable_state", `cannot read events for ${goalId}`, { goal_id: goalId, errors: [{ line: index + 1, message: error.message }] });
    }
    if (!event || typeof event !== "object" || event.type !== "proposal.assessed") return line;
    if (!assessmentRecordForm(event.payload?.request)) {
      fail("assessment_mismatch", "proposal.assessed carries an unrecognized request record form", { goal_id: goalId, event_id: event.id });
    }
    const request = compactedAssessmentRequest(event.payload.request, "assessment_mismatch", earlier);
    rememberAssessedRequest(earlier, event.id, request ?? event.payload.request);
    if (!request) return line;
    const compact = JSON.stringify({ ...event, payload: { ...event.payload, request } });
    changed.push({ id: event.id, bytes_before: Buffer.byteLength(line), bytes_after: Buffer.byteLength(compact) });
    return compact;
  });
  const text = lines.length ? lines.join("\n") + (trailing ? "\n" : "") : raw;
  const summary = { ok: true, command: "goal compact", goal_id: goalId, applied: !context.dryRun && changed.length > 0,
    ...(context.dryRun ? { dry_run: true } : {}), path: `.gdd/goals/${goalId}/events.jsonl`, events, changed,
    bytes_before: before, bytes_after: changed.length ? Buffer.byteLength(text) : before };
  if (context.dryRun || !changed.length) return summary;
  writeTextAtomic(path, text);
  const reread = loadEvents(path);
  if (reread.errors.length) fail("unreadable_state", `the compacted log for ${goalId} does not read back`, { goal_id: goalId, errors: reread.errors });
  return summary;
});

// governs: B-4a15e7e4
define("goal repair-event-ids", (context) => {
  const goalId = resolveGoalId(context);
  const tx = new GoalTx(context, goalId);
  const replay = replayCheck(context, tx.events);
  if (replay.replayed) return { ok: true, command: "goal.event-ids-repaired", goal_id: goalId, replayed: true, applied: false, changes: [] };
  const repair = repairGoalEventIds(context, tx.events, goalId);
  if (!repair.mappings.length) return { ok: true, command: "goal.event-ids-repaired", goal_id: goalId, applied: false, changes: [], mappings: [] };
  tx.repairedEvents = repair.events;
  tx.events = repair.events;
  tx.changes.push(...repair.mappings.map(row => `~event ${row.from} -> ${row.to} at index ${row.index}`));
  return tx.commit("goal.event-ids-repaired", { mappings: repair.mappings });
});

/** Validate optional human override flags on `goal reconcile`; returns the trimmed approver or null when omitted. */
// governs: B-930548bf
function reconcileApprover(context, goalId, selectFrom) {
  const approvedByRaw = one(context.flags, "approved-by", null);
  if (approvedByRaw === null) return null;
  if (context.actor === true || !String(context.actor).trim()) {
    fail("invalid_value", "--actor must be a non-empty actor name when overriding goal reconcile", { actor: context.actor });
  }
  if (approvedByRaw === true || !String(approvedByRaw).trim()) {
    fail("approval_required", "--approved-by must name the person authorizing the reconciliation override", { goal_id: goalId });
  }
  const approver = String(approvedByRaw).trim();
  if (approver.toLowerCase() === String(context.actor).trim().toLowerCase()) {
    fail("self_approval_refused", "--approved-by must name a person distinct from --actor on goal reconcile", {
      approved_by: approver,
      actor: context.actor,
    });
  }
  if (selectFrom === null || !String(selectFrom).trim()) {
    fail("invalid_value", "--approved-by requires --select-from naming the side whose history stands (ours, theirs, or conflict label)", {
      goal_id: goalId,
    });
  }
  return approver;
}

/**
 * Rebuild one goal's records after a merge left its event history forked. The selected side's tail keeps its ids;
 * the other side's events follow it renumbered, an event both sides recorded is dropped, and goal.json, graph.json
 * and goal.md are rewritten from the selected snapshot with the other side's restatements replayed. With --select-from
 * and --approved-by WHO, overrides divergent tails or conflicting restatements by keeping only the chosen side. A
 * goal.reconciled event records the sides, what was kept, renumbered and dropped. Whatever cannot be merged without
 * choosing between conflicting claims refuses goal_history_forked naming both tails, and every refusal writes nothing.
 */
// governs: B-930548bf, B-2d94f13b
define("goal reconcile", (context) => {
  const goalId = resolveGoalId(context);
  const selectFrom = optionalValue(context.flags, "select-from");
  lockGoalWrite(context, goalId);
  try {
    const approver = reconcileApprover(context, goalId, selectFrom);
    return reconcileGoalCore(context, {
      goalId,
      selectFrom,
      approver,
      autoSelectReplayable: false,
      writeGoalSnapshot,
      operationIdFor,
    });
  }
  finally { unlockGoalWrite(goalId); }
});
