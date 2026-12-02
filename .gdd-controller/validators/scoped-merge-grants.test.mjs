// Process designer: Rodney Willis
// Tests for scoped bounded merge/push grants (SMG-NNNN), precedence, enforcement,
// lifecycle auto-expiry, fail-closed validation, and presentation formatting.
import { fixtureDir } from "./fixture-temp.mjs";
import { commitFixtureSetup, preTargetedCloseFixture } from "./legacy-close-fixture.mjs";
import { fixtureControllerArgs } from "./session-fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readAutonomy, readScopedMergeGrants, resolveEffectiveMergeAuthority } from "../lib/audit.mjs";
import { SCOPED_MERGE_GRANT_ID, literal, readableResult, references, responseRecords, workspaceReferences } from "../lib/presentation.mjs";

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
delete process.env.GDD_CERTIFICATION_CONFIG;

function gdd(root, args, { actor = "agent", now = "2026-11-27T12:00:00Z", env: extraEnv = {}, text = false } = {}) {
  const argv = [controller, "--workspace", root, "--actor", actor, ...(now === null ? [] : ["--now", now]), ...args, ...(text ? ["--text"] : [])];
  const env = { ...process.env, ...extraEnv };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, fixtureControllerArgs(argv), { encoding: "utf8", env });
  assert.ok(result.stdout, `no stdout from gdd ${args.join(" ")}: ${result.stderr}`);
  return text ? result.stdout : JSON.parse(result.stdout);
}

function git(root, ...args) {
  const result = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });
  assert.equal(result.status, 0, `git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
}

function commit(root, msg = "fixture") {
  git(root, "add", ".");
  git(root, "commit", "-qm", msg);
  return git(root, "rev-parse", "HEAD");
}

function initRepo(t, { withRemote = false } = {}) {
  const root = fixtureDir("gdd-smg-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(gdd(root, ["init"]).ok, true);
  git(root, "init", "-qb", "main");
  git(root, "config", "user.name", "Fixture");
  git(root, "config", "user.email", "fixture@example.invalid");
  mkdirSync(join(root, "tests"), { recursive: true });
  writeFileSync(join(root, "tests/smoke.test.mjs"), "// verifies: none -- fixture smoke test\nimport test from 'node:test';\ntest('ok', () => {});\n");
  assert.equal(gdd(root, ["test", "configure", "--pattern", "tests/*.test.mjs", "--command", "node --test {files}", "--results", "exit", "--approved-by", "Rodney Willis"]).ok, true);
  commit(root, "base");
  let remote = null;
  if (withRemote) {
    remote = fixtureDir("gdd-smg-remote-");
    t.after(() => rmSync(remote, { recursive: true, force: true }));
    git(remote, "init", "--bare", "-qb", "main");
    git(root, "remote", "add", "origin", remote);
    git(root, "push", "-qu", "origin", "main");
  }
  return { root, remote };
}

function startLegacyGoal(root, title, { close = false, checkoutBranch = true } = {}) {
  const started = gdd(root, ["goal", "start", "--title", title, "--outcome", `${title} works`, "--success", "It works", "--legacy-source", `fixture-${title}`, "--approved-by", "Rodney Willis"]);
  assert.equal(started.ok, true, JSON.stringify(started));
  const goalId = started.goal_id;
  const branch = started.goal.branch;
  commit(root, `start ${goalId}`);
  if (checkoutBranch) {
    git(root, "checkout", "-qb", branch);
  }
  if (close) {
    satisfyGoal(root, goalId);
  }
  return { goalId, branch };
}

function satisfyGoal(root, goalId) {
  assert.equal(gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "Fixture passed"]).ok, true);
  assert.equal(gdd(root, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified", "--certifier", "fixture person", "--producer", "fixture/reasoning", "--verdict", "pass", "--summary", "Fixture certified"]).ok, true);
  preTargetedCloseFixture(root, ["goal", "close", "--goal", goalId]);
  const closed = gdd(root, ["goal", "close", "--goal", goalId]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  commit(root, `close ${goalId}`);
}

// verifies: B-0acebc93, B-6ea99994, B-ab69fbf3
test("autonomy merge grant, revoke, and complete-push enforce valid target/tier combinations, strict flags, remote validation, and human approval", (t) => {
  const { root } = initRepo(t, { withRemote: true });
  const autonomyPath = join(root, ".gdd/autonomy.json");

  // Unknown sub-actions, extra operands, and extraneous per-sub-action flags refuse invalid_value without writing.
  for (const args of [
    ["autonomy", "merge"],
    ["autonomy", "merge", "bogus", "--approved-by", "Pat"],
    ["autonomy", "merge", "enable", "extra", "--approved-by", "Pat"],
    ["autonomy", "merge", "enable", "--tier", "local_main", "--approved-by", "Pat"],
    ["autonomy", "merge", "disable", "--goal", "GOAL-1", "--approved-by", "Pat"],
    ["autonomy", "merge", "grant", "--commit", "0".repeat(40), "--approved-by", "Pat"],
    ["autonomy", "merge", "revoke", "--tier", "manual"],
    ["autonomy", "merge", "complete-push", "--approved-by", "Pat"],
  ]) {
    const res = gdd(root, args);
    assert.equal(res.code, "invalid_value", `${args.join(" ")}: ${JSON.stringify(res)}`);
  }

  const { goalId: g1, branch: b1 } = startLegacyGoal(root, "Standalone goal");
  git(root, "checkout", "main");
  const { goalId: g2 } = startLegacyGoal(root, "Batch member", { checkoutBranch: false });
  const rel = gdd(root, ["release", "create", "--name", "Batch one", "--kind", "batch", "--goal", g2]);
  assert.equal(rel.ok, true, JSON.stringify(rel));
  const batchId = rel.release_id;
  commit(root, "create batch");

  // Target and tier validation errors on autonomy merge grant.
  assert.equal(gdd(root, ["autonomy", "merge", "grant", "--tier", "local_main", "--approved-by", "Pat"]).code, "missing_argument");
  assert.equal(gdd(root, ["autonomy", "merge", "grant", "--goal", g1, "--approved-by", "Pat"]).code, "missing_argument");
  assert.equal(gdd(root, ["autonomy", "merge", "grant", "--goal", g1, "--release", batchId, "--tier", "local_main", "--approved-by", "Pat"]).code, "invalid_value");
  assert.equal(gdd(root, ["autonomy", "merge", "grant", "--goal", g1, "--tier", "force", "--approved-by", "Pat"]).code, "invalid_value");
  assert.equal(gdd(root, ["autonomy", "merge", "grant", "--goal", g1, "--tier", "integration_only", "--approved-by", "Pat"]).code, "invalid_value");
  assert.equal(gdd(root, ["autonomy", "merge", "grant", "--goal", g2, "--tier", "local_main", "--approved-by", "Pat"]).code, "invalid_value");
  assert.equal(gdd(root, ["autonomy", "merge", "grant", "--goal", "GOAL-missing", "--tier", "local_main", "--approved-by", "Pat"]).code, "no_such_goal");
  assert.equal(gdd(root, ["autonomy", "merge", "grant", "--release", "REL-missing", "--tier", "local_main", "--approved-by", "Pat"]).code, "no_such_release");
  assert.equal(gdd(root, ["autonomy", "merge", "grant", "--goal", g1, "--tier", "local_main", "--remote", "origin", "--approved-by", "Pat"]).code, "invalid_value");
  assert.equal(gdd(root, ["autonomy", "merge", "grant", "--goal", g1, "--tier", "push_main", "--remote", "unconfigured", "--approved-by", "Pat"]).code, "invalid_remote");
  assert.equal(gdd(root, ["autonomy", "merge", "grant", "--goal", g1, "--tier", "push_main", "--remote", "-upload-pack=evil", "--approved-by", "Pat"]).code, "invalid_remote");
  assert.equal(gdd(root, ["autonomy", "merge", "grant", "--goal", g1, "--tier", "local_main"]).code, "human_authorization_required");
  assert.equal(gdd(root, ["autonomy", "merge", "grant", "--goal", g1, "--tier", "local_main", "--approved-by", "Agent"], { actor: "agent", now: null, env: { GDD_RUN_SANDBOX: "1" } }).code, "self_approval_refused");
  assert.equal(gdd(root, ["autonomy", "merge", "grant", "--goal", g1, "--tier", "local_main", "--approved-by", "Pat"], { actor: "agent", env: { GDD_RUN_SANDBOX: "1" } }).code, "clock_override_refused");

  // Dry run previews without writing .gdd/autonomy.json.
  const dry = gdd(root, ["autonomy", "merge", "grant", "--goal", g1, "--tier", "local_main", "--approved-by", "Pat", "--dry-run"]);
  assert.equal(dry.ok, true);
  assert.equal(dry.applied, false);
  assert.equal(dry.grant.id, "SMG-0001");
  assert.equal(dry.grant.force_push, false);

  // Grant integration_only on batch.
  const batchInt = gdd(root, ["autonomy", "merge", "grant", "--release", batchId, "--tier", "integration_only", "--approved-by", "Pat"]);
  assert.equal(batchInt.ok, true, JSON.stringify(batchInt));
  assert.equal(batchInt.grant.id, "SMG-0001");
  assert.equal(batchInt.grant.scope_kind, "batch");
  assert.equal(batchInt.grant.integration_branch, `release/${batchId.toLowerCase()}`);
  assert.equal(batchInt.grant.target_branch, `release/${batchId.toLowerCase()}`);
  assert.equal(batchInt.grant.remote, null);
  assert.equal(batchInt.grant.force_push, false);
  assert.deepEqual(batchInt.grant.requires_passing_gates, ["close-check", "release verify"]);

  // Re-granting on the same batch archives SMG-0001 into scoped_merge_history as superseded.
  const batchPush = gdd(root, ["autonomy", "merge", "grant", "--release", batchId, "--tier", "push_main", "--approved-by", "Pat"]);
  assert.equal(batchPush.ok, true, JSON.stringify(batchPush));
  assert.equal(batchPush.grant.id, "SMG-0002");
  assert.equal(batchPush.grant.integration_branch, `release/${batchId.toLowerCase()}`);
  assert.equal(batchPush.grant.target_branch, "main");
  assert.equal(batchPush.grant.remote, "origin");

  // Satisfied unlanded goal IS eligible for grant; complete-push refuses non-push_main & invalid SHA.
  git(root, "checkout", b1);
  satisfyGoal(root, g1);
  const goalLocal = gdd(root, ["autonomy", "merge", "grant", "--goal", g1, "--tier", "local_main", "--approved-by", "Pat"]);
  assert.equal(goalLocal.ok, true, JSON.stringify(goalLocal));
  assert.equal(goalLocal.grant.id, "SMG-0003");
  assert.equal(gdd(root, ["autonomy", "merge", "complete-push", "--grant", "SMG-0003"]).code, "invalid_value");

  const goalPush = gdd(root, ["autonomy", "merge", "grant", "--goal", g1, "--tier", "push_main", "--approved-by", "Pat"]);
  assert.equal(goalPush.ok, true);
  assert.equal(goalPush.grant.id, "SMG-0004");
  assert.equal(gdd(root, ["autonomy", "merge", "complete-push"]).code, "missing_argument");
  assert.equal(gdd(root, ["autonomy", "merge", "complete-push", "--grant", "SMG-9999"]).code, "no_such_grant");
  assert.equal(gdd(root, ["autonomy", "merge", "complete-push", "--grant", "SMG-0001"]).code, "already_inactive");
  // Neither land_commit nor --commit present -> invalid_value.
  assert.equal(gdd(root, ["autonomy", "merge", "complete-push", "--grant", "SMG-0004"]).code, "invalid_value");
  // Unrecognized --commit forms -> invalid_value (Rule 17).
  for (const badSha of ["abc", "0".repeat(39), "G".repeat(40), "0".repeat(41), "0".repeat(63), "0".repeat(65)]) {
    assert.equal(gdd(root, ["autonomy", "merge", "complete-push", "--grant", "SMG-0004", "--commit", badSha]).code, "invalid_value", badSha);
  }

  // Revoke validation and persistence.
  assert.equal(gdd(root, ["autonomy", "merge", "revoke"]).code, "missing_argument");
  assert.equal(gdd(root, ["autonomy", "merge", "revoke", "--grant", "SMG-9999"]).code, "no_such_grant");
  assert.equal(gdd(root, ["autonomy", "merge", "revoke", "--grant", "SMG-0001"]).code, "already_inactive");
  const dryRevoke = gdd(root, ["autonomy", "merge", "revoke", "--grant", "SMG-0002", "--reason", "testing dry run", "--dry-run"]);
  assert.equal(dryRevoke.applied, false);
  const revoked = gdd(root, ["autonomy", "merge", "revoke", "--grant", "SMG-0002", "--reason", "operator revoked"]);
  assert.equal(revoked.ok, true, JSON.stringify(revoked));
  assert.equal(revoked.revoked.status, "revoked");
  assert.equal(revoked.revoked.revocation_reason, "operator revoked");
  assert.equal(gdd(root, ["autonomy", "merge", "revoke", "--grant", "SMG-0002"]).code, "already_inactive");

  // Landed / accepted / cancelled goals refuse goal_immutable.
  commit(root, "commit grants before checkout");
  git(root, "checkout", "main");
  git(root, "merge", "--no-edit", b1);
  git(root, "branch", "-d", b1);
  assert.equal(gdd(root, ["goal", "land", "--goal", g1]).ok, true);
  assert.equal(gdd(root, ["autonomy", "merge", "grant", "--goal", g1, "--tier", "local_main", "--approved-by", "Pat"]).code, "goal_immutable");
  assert.equal(gdd(root, ["autonomy", "--goal", g1]).merge_authority.target_id, g1);
  assert.ok(readFileSync(autonomyPath, "utf8").includes("SMG-0004"));
});

// verifies: B-0acebc93, B-6ea99994
test("corrupt scoped_merge_grants or scoped_merge_history fails closed with unreadable_state across all readers", (t) => {
  const { root } = initRepo(t);
  const { goalId } = startLegacyGoal(root, "Corrupt fixture", { close: true });
  const autonomyPath = join(root, ".gdd/autonomy.json");
  const validEntry = {
    schema_version: "1.0",
    id: "SMG-0001",
    scope_kind: "goal",
    target_id: goalId,
    tier: "local_main",
    integration_branch: "main",
    target_branch: "main",
    remote: null,
    force_push: false,
    requires_passing_gates: ["close-check", "release verify"],
    approved_by: "Pat",
    actor: "agent",
    at: "2026-11-27T12:00:00Z",
    land_commit: null,
    status: "active",
  };
  const corruptPayloads = [
    { scoped_merge_grants: "not-an-array" },
    { scoped_merge_history: {} },
    { scoped_merge_grants: [{ ...validEntry, force_push: true }] },
    { scoped_merge_grants: [{ ...validEntry, tier: "integration_only" }] },
    { scoped_merge_grants: [{ ...validEntry, remote: "origin" }] },
    { scoped_merge_grants: [{ ...validEntry, status: "expired" }] },
    { scoped_merge_grants: [{ ...validEntry, approved_by: " " }] },
    { scoped_merge_grants: [{ ...validEntry, id: "SMG-1" }] },
    { scoped_merge_grants: [{ ...validEntry, requires_passing_gates: ["close-check"] }] },
    { scoped_merge_history: [{ ...validEntry, status: "active" }] },
    { scoped_merge_grants: [validEntry, { ...validEntry, id: "SMG-0002" }] },
  ];
  for (const payload of corruptPayloads) {
    writeFileSync(autonomyPath, JSON.stringify({ schema_version: "1.0", grant: null, history: [], ...payload }));
    assert.throws(() => readAutonomy(root), (err) => err.code === "unreadable_state", JSON.stringify(payload));
    assert.equal(gdd(root, ["autonomy"]).code, "unreadable_state", JSON.stringify(payload));
    assert.equal(gdd(root, ["next", "--goal", goalId]).code, "unreadable_state", JSON.stringify(payload));
    assert.equal(gdd(root, ["autonomy", "merge", "grant", "--goal", goalId, "--tier", "local_main", "--approved-by", "Pat"]).code, "unreadable_state", JSON.stringify(payload));
  }
});

// verifies: B-0acebc93, B-db2faf51, B-6ea99994
test("effective merge authority precedence honors goal SMG > batch SMG > RMG-NNNN and manual narrows RMG-NNNN including liveGoal", (t) => {
  const { root } = initRepo(t, { withRemote: true });
  const { goalId: g1, branch: b1 } = startLegacyGoal(root, "Batch goal", { checkoutBranch: false });
  const { goalId: g2, branch: b2 } = startLegacyGoal(root, "Standalone goal", { checkoutBranch: false });

  const created = gdd(root, ["release", "create", "--name", "Precedence batch", "--kind", "batch", "--goal", g1]);
  assert.equal(created.ok, true, JSON.stringify(created));
  const batchId = created.release_id;
  commit(root, "batch");

  git(root, "checkout", "-qb", b1);
  satisfyGoal(root, g1);
  git(root, "checkout", "main");
  git(root, "checkout", "-qb", b2);
  satisfyGoal(root, g2);
  git(root, "checkout", "main");

  // Enable repo-wide RMG-0001.
  assert.equal(gdd(root, ["autonomy", "merge", "enable", "--approved-by", "Pat"]).ok, true);
  let auth1 = gdd(root, ["autonomy", "--goal", g1]);
  assert.equal(auth1.merge_authority.source, "repository");
  assert.equal(auth1.merge_authority.tier, "local_main");
  assert.equal(auth1.merge_authority.grant_id, "RMG-0001");

  // Both --goal and --release together refuse invalid_value.
  assert.equal(gdd(root, ["autonomy", "--goal", g1, "--release", batchId]).code, "invalid_value");

  // Batch integration_only overrides RMG-0001 for g1: g1 can land into release/<id>, batch cannot land into main.
  assert.equal(gdd(root, ["autonomy", "merge", "grant", "--release", batchId, "--tier", "integration_only", "--approved-by", "Pat"]).ok, true);
  commit(root, "commit grants");
  git(root, "checkout", b1);
  git(root, "checkout", "main", "--", ".gdd/autonomy.json");
  const nextG1 = gdd(root, ["next", "--goal", g1]);
  assert.equal(nextG1.action, "land_goal");
  assert.equal(nextG1.human_authorization_required, false);
  assert.equal(nextG1.merge_grant, "SMG-0001");
  assert.equal(nextG1.merge_tier, "integration_only");
  const relAuth = gdd(root, ["autonomy", "--release", batchId]).merge_authority;
  assert.equal(relAuth.allows_integration_merge, true);
  assert.equal(relAuth.allows_local_main, false);
  assert.equal(relAuth.allows_push_main, false);

  // Scoped manual on standalone g2 narrows repo-wide RMG-0001 back to human_authorization_required: true and liveGoal false.
  git(root, "checkout", b2);
  git(root, "checkout", "main", "--", ".gdd/autonomy.json");
  const { goalId: gWait } = startLegacyGoal(root, "Waiting goal", { checkoutBranch: false });
  const startedSession = gdd(root, ["session", "start", "--goal", g2, "--approved-by", "Pat", "--interval-seconds", "60"]);
  assert.equal(startedSession.ok, true, JSON.stringify(startedSession));
  const sessionId = startedSession.session.session_id;
  assert.equal(gdd(root, ["autonomy", "merge", "grant", "--goal", g2, "--tier", "manual", "--approved-by", "Pat"]).ok, true);
  const nextG2 = gdd(root, ["next", "--goal", g2], { now: "2026-11-27T12:00:30Z" });
  assert.equal(nextG2.action, "land_goal");
  assert.equal(nextG2.human_authorization_required, true);
  assert.equal(nextG2.merge_grant, null);
  assert.equal(nextG2.merge_tier, "manual");
  assert.equal(nextG2.session.end, true);
  assert.equal(gdd(root, ["goal", "switch", "--goal", gWait], { now: "2026-11-27T12:00:40Z" }).ok, true);
  assert.equal(gdd(root, ["decide", "request", "--goal", gWait, "--trigger", "trust_boundary_or_regulated_data_change", "--question", "Wait?", "--option", "yes", "--option", "no"], { now: "2026-11-27T12:01:30Z" }).ok, true);
  assert.equal(gdd(root, ["session", "report", "--session", sessionId], { now: "2026-11-27T12:02:00Z" }).ok, true);
  const contStopped = gdd(root, ["session", "continue", "--session", sessionId, "--actor", "coordinator"], { now: "2026-11-27T12:02:01Z" });
  assert.equal(contStopped.code, "person_waiting", JSON.stringify(contStopped));

  // Upgrading g2 from manual to local_main makes liveGoal true and session continue succeed.
  assert.equal(gdd(root, ["autonomy", "merge", "grant", "--goal", g2, "--tier", "local_main", "--approved-by", "Pat"]).ok, true);
  const contOk = gdd(root, ["session", "continue", "--session", sessionId, "--actor", "coordinator"], { now: "2026-11-27T12:02:03Z" });
  assert.equal(contOk.ok, true, JSON.stringify(contOk));
});

// verifies: B-a32f2439, B-0acebc93, B-6ea99994
test("merge next honors batch integration_only, local_main, push_main, and manual narrowing over RMG-NNNN", (t) => {
  const { root } = initRepo(t, { withRemote: true });
  git(root, "remote", "add", "other", join(root, ".git")); // safe configured non-origin remote
  const { goalId: g1, branch: b1 } = startLegacyGoal(root, "Member one", { checkoutBranch: false });
  const { goalId: g2, branch: b2 } = startLegacyGoal(root, "Member two", { checkoutBranch: false });
  const { goalId: g3, branch: b3 } = startLegacyGoal(root, "Member three", { checkoutBranch: false });
  const rel = gdd(root, ["release", "create", "--name", "Merge batch", "--kind", "batch", "--goal", g1, "--goal", g2, "--goal", g3]);
  assert.equal(rel.ok, true, JSON.stringify(rel));
  const relId = rel.release_id;
  const relBranch = rel.release.branch;
  commit(root, "create batch");
  git(root, "checkout", "-qb", relBranch);
  for (const [goalId, branch] of [[g1, b1], [g2, b2], [g3, b3]]) {
    git(root, "checkout", "-qb", branch, relBranch);
    satisfyGoal(root, goalId);
  }
  git(root, "checkout", relBranch);

  // Enable RMG-0001, then narrow batch with manual -> refuses merge next.
  assert.equal(gdd(root, ["autonomy", "merge", "enable", "--approved-by", "Pat"]).ok, true);
  assert.equal(gdd(root, ["autonomy", "merge", "grant", "--release", relId, "--tier", "manual", "--approved-by", "Pat"]).ok, true);
  commit(root, "commit manual grant");
  assert.equal(gdd(root, ["merge", "next", "--release", relId]).code, "human_authorization_required");

  // integration_only permits landing g1 locally, refuses --push.
  assert.equal(gdd(root, ["autonomy", "merge", "grant", "--release", relId, "--tier", "integration_only", "--approved-by", "Pat"]).ok, true);
  commit(root, "commit integration_only grant");
  assert.equal(gdd(root, ["merge", "next", "--release", relId, "--push"]).code, "human_authorization_required");
  const land1 = gdd(root, ["merge", "next", "--release", relId]);
  assert.equal(land1.ok, true, JSON.stringify(land1));
  assert.equal(land1.landed, g1);
  assert.deepEqual(land1.authority, { merge_grant: "SMG-0002", merge_tier: "integration_only" });

  // local_main permits landing g2 locally, refuses --push.
  assert.equal(gdd(root, ["autonomy", "merge", "grant", "--release", relId, "--tier", "local_main", "--approved-by", "Pat"]).ok, true);
  commit(root, "commit local_main grant");
  assert.equal(gdd(root, ["merge", "next", "--release", relId, "--push"]).code, "human_authorization_required");
  const land2 = gdd(root, ["merge", "next", "--release", relId]);
  assert.equal(land2.ok, true, JSON.stringify(land2));
  assert.equal(land2.landed, g2);
  assert.deepEqual(land2.authority, { merge_grant: "SMG-0003", merge_tier: "local_main" });

  // push_main on origin permits --push to origin, refuses --push --remote other without --approved-by.
  assert.equal(gdd(root, ["autonomy", "merge", "grant", "--release", relId, "--tier", "push_main", "--remote", "origin", "--approved-by", "Pat"]).ok, true);
  commit(root, "commit grant before merge next");
  assert.equal(gdd(root, ["merge", "next", "--release", relId, "--push", "--remote", "other"]).code, "human_authorization_required");
  const land3 = gdd(root, ["merge", "next", "--release", relId, "--push"]);
  assert.equal(land3.ok, true, JSON.stringify(land3));
  assert.equal(land3.landed, g3);
  assert.ok(land3.pushed && land3.pushed.remote === "origin" && land3.pushed.branch === relBranch);
  assert.ok(land3.verified && land3.verified.verdict === "pass");

  // Batch is now complete (from release verify), and SMG-0004 push_main MUST STILL BE ACTIVE!
  const relAuth = gdd(root, ["autonomy", "--release", relId]);
  assert.equal(relAuth.scoped_merge_grants.length, 1);
  assert.equal(relAuth.scoped_merge_grants[0].id, "SMG-0004");
  assert.equal(relAuth.merge_authority.tier, "push_main");
  assert.equal(relAuth.merge_authority.allows_push_main, true);

  // Landing batch on main stamps land_commit while keeping push_main active until push completes!
  git(root, "checkout", "main");
  git(root, "merge", "--ff-only", relBranch);
  git(root, "branch", "-d", relBranch);
  const relLand = gdd(root, ["release", "land", "--release", relId]);
  assert.equal(relLand.ok, true, JSON.stringify(relLand));
  const afterLand = gdd(root, ["autonomy", "--release", relId]);
  assert.equal(afterLand.scoped_merge_grants.length, 1);
  assert.equal(afterLand.scoped_merge_grants[0].land_commit, git(root, "rev-parse", "HEAD"));
  assert.equal(afterLand.merge_authority.allows_push_main, true);

  // Push main to origin: readScopedMergeGrants detects ancestry dynamically without mutating disk!
  git(root, "push", "-q", "origin", "main");
  const dynamicRead = readScopedMergeGrants(root);
  assert.equal(dynamicRead.active.length, 0);
  assert.equal(resolveEffectiveMergeAuthority(root, { releaseId: relId }).allows_push_main, false);
  // complete-push persists the expiry cleanly even after refs/remotes/origin/main updated!
  const completed = gdd(root, ["autonomy", "merge", "complete-push", "--grant", "SMG-0004"]);
  assert.equal(completed.ok, true, JSON.stringify(completed));
  assert.equal(completed.grant.status, "expired");
  assert.equal(completed.grant.expired_reason, "pushed");
  assert.equal(completed.grant.pushed_commit, git(root, "rev-parse", "HEAD"));
});

// verifies: B-0acebc93, B-6ea99994
test("lifecycle expiry expires standalone grants on join/accept/cancel and batch grants on land/join/deploy/cancel", (t) => {
  const { root } = initRepo(t, { withRemote: true });
  const { goalId: gAccept, branch: bAccept } = startLegacyGoal(root, "Accept target", { close: true });
  assert.equal(gdd(root, ["autonomy", "merge", "grant", "--goal", gAccept, "--tier", "push_main", "--approved-by", "Pat"]).ok, true);
  git(root, "checkout", "main");
  git(root, "merge", "--ff-only", bAccept);
  git(root, "branch", "-d", bAccept);
  assert.equal(gdd(root, ["goal", "land", "--goal", gAccept]).ok, true);
  assert.equal(gdd(root, ["autonomy", "--goal", gAccept]).merge_authority.tier, "push_main");
  assert.equal(gdd(root, ["goal", "accept", "--goal", gAccept, "--approved-by", "Pat"]).ok, true);
  assert.equal(gdd(root, ["autonomy", "--goal", gAccept]).merge_authority.tier, null);

  // goal cancel expires standalone push_main grant.
  const { goalId: gCancel } = startLegacyGoal(root, "Cancel target", { checkoutBranch: false });
  assert.equal(gdd(root, ["autonomy", "merge", "grant", "--goal", gCancel, "--tier", "push_main", "--approved-by", "Pat"]).ok, true);
  assert.equal(gdd(root, ["goal", "cancel", "--goal", gCancel, "--approved-by", "Pat"]).ok, true);
  assert.equal(gdd(root, ["autonomy", "--goal", gCancel]).merge_authority.tier, null);

  // release create & release add-goal expire standalone goal grant with joined_release.
  const { goalId: gJoin1 } = startLegacyGoal(root, "Join create", { checkoutBranch: false });
  const { goalId: gJoin2 } = startLegacyGoal(root, "Join add", { checkoutBranch: false });
  assert.equal(gdd(root, ["autonomy", "merge", "grant", "--goal", gJoin1, "--tier", "local_main", "--approved-by", "Pat"]).ok, true);
  assert.equal(gdd(root, ["autonomy", "merge", "grant", "--goal", gJoin2, "--tier", "push_main", "--approved-by", "Pat"]).ok, true);
  const relShip = gdd(root, ["release", "create", "--name", "Ship release", "--goal", gJoin1]);
  assert.equal(relShip.ok, true);
  assert.equal(gdd(root, ["autonomy", "--goal", gJoin1]).scoped_merge_grants.some((g) => g.target_id === gJoin1), false);
  assert.equal(gdd(root, ["autonomy", "--goal", gJoin1]).merge_authority.tier, null);
  assert.equal(gdd(root, ["release", "add-goal", "--release", relShip.release_id, "--goal", gJoin2]).ok, true);
  assert.equal(gdd(root, ["autonomy", "--goal", gJoin2]).scoped_merge_grants.some((g) => g.target_id === gJoin2), false);
  assert.equal(gdd(root, ["autonomy", "--goal", gJoin2]).merge_authority.tier, null);

  // release add-goal --from-batch expires batch push_main grant with release.joined.
  const { goalId: gBatch, branch: bBatch } = startLegacyGoal(root, "Joined batch goal", { checkoutBranch: false });
  const batch = gdd(root, ["release", "create", "--name", "Joinable batch", "--kind", "batch", "--goal", gBatch]);
  assert.equal(batch.ok, true);
  const batchId = batch.release_id;
  commit(root, "batch created");
  git(root, "checkout", "-qb", batch.release.branch);
  git(root, "checkout", "-qb", bBatch, batch.release.branch);
  satisfyGoal(root, gBatch);
  git(root, "checkout", batch.release.branch);
  git(root, "merge", "--ff-only", bBatch);
  git(root, "branch", "-d", bBatch);
  assert.equal(gdd(root, ["goal", "land", "--goal", gBatch]).ok, true);
  commit(root, "member landed");
  assert.equal(gdd(root, ["release", "verify", "--release", batchId, "--summary", "verified"]).ok, true);
  commit(root, "verified");
  assert.equal(gdd(root, ["autonomy", "merge", "grant", "--release", batchId, "--tier", "push_main", "--approved-by", "Pat"]).ok, true);
  commit(root, "grant batch push_main");
  const destRel = gdd(root, ["release", "create", "--name", "Destination release", "--goal", gAccept]);
  assert.equal(destRel.ok, true, JSON.stringify(destRel));
  const joined = gdd(root, ["release", "add-goal", "--release", destRel.release_id, "--from-batch", batchId]);
  assert.equal(joined.ok, true, JSON.stringify(joined));
  assert.equal(gdd(root, ["autonomy", "--release", batchId]).scoped_merge_grants.length, 0);

  // release cancel expires batch grant.
  const { goalId: gRelCancel } = startLegacyGoal(root, "Release cancel goal", { checkoutBranch: false });
  const cancelRel = gdd(root, ["release", "create", "--name", "Cancel release", "--kind", "batch", "--goal", gRelCancel]);
  assert.equal(gdd(root, ["autonomy", "merge", "grant", "--release", cancelRel.release_id, "--tier", "local_main", "--approved-by", "Pat"]).ok, true);
  assert.equal(gdd(root, ["release", "cancel", "--release", cancelRel.release_id]).ok, true);
  assert.equal(gdd(root, ["autonomy", "--release", cancelRel.release_id]).scoped_merge_grants.length, 0);

  // release land expires non-push batch grants (manual, integration_only, local_main).
  for (const tier of ["manual", "integration_only", "local_main"]) {
    const { goalId: gTier, branch: bTier } = startLegacyGoal(root, `Land expire ${tier}`, { checkoutBranch: false });
    const batchTier = gdd(root, ["release", "create", "--name", `Land batch ${tier}`, "--kind", "batch", "--goal", gTier]);
    assert.equal(batchTier.ok, true);
    const batchTierId = batchTier.release_id;
    commit(root, `batch ${tier}`);
    git(root, "checkout", "-qb", batchTier.release.branch);
    git(root, "checkout", "-qb", bTier, batchTier.release.branch);
    satisfyGoal(root, gTier);
    git(root, "checkout", batchTier.release.branch);
    git(root, "merge", "--ff-only", bTier);
    git(root, "branch", "-d", bTier);
    assert.equal(gdd(root, ["goal", "land", "--goal", gTier]).ok, true);
    commit(root, `land member ${tier}`);
    assert.equal(gdd(root, ["release", "verify", "--release", batchTierId, "--summary", "verified"]).ok, true);
    commit(root, `verify ${tier}`);
    assert.equal(gdd(root, ["autonomy", "merge", "grant", "--release", batchTierId, "--tier", tier, "--approved-by", "Pat"]).ok, true);
    commit(root, `grant ${tier}`);
    git(root, "checkout", "main");
    git(root, "merge", "--ff-only", batchTier.release.branch);
    git(root, "branch", "-d", batchTier.release.branch);
    const relLanded = gdd(root, ["release", "land", "--release", batchTierId]);
    assert.equal(relLanded.ok, true, JSON.stringify(relLanded));
    const afterTier = gdd(root, ["autonomy", "--release", batchTierId]);
    assert.equal(afterTier.scoped_merge_grants.length, 0, tier);
    assert.ok(afterTier.scoped_merge_history.some((h) => h.target_id === batchTierId && h.expired_reason === "release.landed"), tier);
  }

  // release deploy expires active release push_main grant.
  const { goalId: gDeploy, branch: bDeploy } = startLegacyGoal(root, "Deploy expire goal", { checkoutBranch: false });
  const depRel = gdd(root, ["release", "create", "--name", "Deploy expire release", "--goal", gDeploy]);
  assert.equal(depRel.ok, true);
  const depRelId = depRel.release_id;
  commit(root, "deploy rel created");
  git(root, "checkout", "-qb", depRel.release.branch);
  git(root, "checkout", "-qb", bDeploy, depRel.release.branch);
  satisfyGoal(root, gDeploy);
  git(root, "checkout", depRel.release.branch);
  git(root, "merge", "--ff-only", bDeploy);
  git(root, "branch", "-d", bDeploy);
  assert.equal(gdd(root, ["goal", "land", "--goal", gDeploy]).ok, true);
  commit(root, "deploy member landed");
  assert.equal(gdd(root, ["release", "verify", "--release", depRelId, "--summary", "verified"]).ok, true);
  commit(root, "deploy rel verified");
  assert.equal(gdd(root, ["autonomy", "merge", "grant", "--release", depRelId, "--tier", "push_main", "--approved-by", "Pat"]).ok, true);
  commit(root, "grant release push_main");
  git(root, "checkout", "main");
  git(root, "merge", "--ff-only", depRel.release.branch);
  git(root, "branch", "-d", depRel.release.branch);
  assert.equal(gdd(root, ["release", "land", "--release", depRelId]).ok, true);
  assert.equal(gdd(root, ["autonomy", "--release", depRelId]).scoped_merge_grants.length, 1);
  assert.equal(gdd(root, ["release", "ready", "--release", depRelId]).ok, true);
  const deployed = gdd(root, ["release", "deploy", "--release", depRelId, "--approved-by", "Pat", "--record-deployment", "--reference", "deploy-test-1"]);
  assert.equal(deployed.ok, true, JSON.stringify(deployed));
  const afterDeploy = gdd(root, ["autonomy", "--release", depRelId]);
  assert.equal(afterDeploy.scoped_merge_grants.length, 0);
  assert.ok(afterDeploy.scoped_merge_history.some((h) => h.target_id === depRelId && h.expired_reason === "release.deployed"));
});

// verifies: B-0acebc93, B-6ea99994
test("goal land and release land stamp refs/heads/main even from observer or unborn HEADs", (t) => {
  const { root } = initRepo(t, { withRemote: true });

  // Case 1: standalone goal landed from observer branch sitting at origin/main while refs/heads/main is ahead.
  const { goalId: gObs, branch: bObs } = startLegacyGoal(root, "Observer branch goal", { close: true });
  git(root, "checkout", "main");
  git(root, "merge", "--no-ff", "-q", "-m", "merge goal snapshot", bObs);
  assert.equal(gdd(root, ["autonomy", "merge", "grant", "--goal", gObs, "--tier", "push_main", "--approved-by", "Pat"]).ok, true);
  commit(root, "goal snapshot and push_main grant");
  git(root, "push", "-q", "-u", "origin", "main");
  // Advance main locally (simulating landing merge after origin/main diverged) and remove goal branch.
  git(root, "checkout", bObs);
  writeFileSync(join(root, "README.md"), "merged-work\n");
  commit(root, "extra goal work");
  git(root, "checkout", "main");
  git(root, "merge", "--no-ff", "-q", "-m", "land goal onto main", bObs);
  git(root, "branch", "-d", bObs);
  const mainCommit1 = git(root, "rev-parse", "refs/heads/main");
  git(root, "checkout", "-qb", "observer", "origin/main");
  const goalLanded = gdd(root, ["goal", "land", "--goal", gObs]);
  assert.equal(goalLanded.ok, true, JSON.stringify(goalLanded));
  const authObs = gdd(root, ["autonomy", "--goal", gObs]);
  assert.equal(authObs.merge_authority.allows_push_main, true);
  assert.equal(authObs.merge_authority.land_commit, mainCommit1);
  git(root, "push", "-q", "origin", "main");
  assert.equal(gdd(root, ["autonomy", "--goal", gObs]).merge_authority.allows_push_main, false);

  // Case 2: release land from an unborn orphan HEAD stamps refs/heads/main cleanly without corrupting autonomy.json.
  git(root, "checkout", "main");
  commit(root, "persist post-push state");
  const { goalId: gUnborn, branch: bUnborn } = startLegacyGoal(root, "Unborn branch release goal", { checkoutBranch: false });
  const rel = gdd(root, ["release", "create", "--name", "Unborn release", "--kind", "batch", "--goal", gUnborn]);
  assert.equal(rel.ok, true);
  const relId = rel.release_id;
  commit(root, "create unborn rel");
  git(root, "checkout", "-qb", rel.release.branch);
  git(root, "checkout", "-qb", bUnborn, rel.release.branch);
  satisfyGoal(root, gUnborn);
  git(root, "checkout", rel.release.branch);
  git(root, "merge", "--ff-only", bUnborn);
  git(root, "branch", "-d", bUnborn);
  assert.equal(gdd(root, ["goal", "land", "--goal", gUnborn]).ok, true);
  commit(root, "land unborn member");
  assert.equal(gdd(root, ["release", "verify", "--release", relId, "--summary", "verified"]).ok, true);
  commit(root, "verify unborn rel");
  assert.equal(gdd(root, ["autonomy", "merge", "grant", "--release", relId, "--tier", "push_main", "--approved-by", "Pat"]).ok, true);
  commit(root, "grant unborn push_main");
  git(root, "checkout", "main");
  git(root, "merge", "--ff-only", rel.release.branch);
  git(root, "branch", "-d", rel.release.branch);
  const mainCommit2 = git(root, "rev-parse", "refs/heads/main");
  git(root, "checkout", "--orphan", "unborn-tmp");
  const relLanded = gdd(root, ["release", "land", "--release", relId]);
  assert.equal(relLanded.ok, true, JSON.stringify(relLanded));
  const authUnborn = gdd(root, ["autonomy", "--release", relId]);
  assert.equal(authUnborn.merge_authority.allows_push_main, true);
  assert.equal(authUnborn.merge_authority.land_commit, mainCommit2);
  git(root, "push", "-q", "origin", "main");
  assert.equal(gdd(root, ["autonomy", "--release", relId]).merge_authority.allows_push_main, false);
});

// verifies: B-0acebc93, B-6ea99994
test("corrupt autonomy.json fails closed before mutating source goals in goal accept or member goals in release deploy", (t) => {
  const { root } = initRepo(t);
  const autonomyPath = join(root, ".gdd/autonomy.json");

  // goal accept with a carried finding must refuse unreadable_state before mutating source goal.
  const { goalId: gSource } = startLegacyGoal(root, "Carry source goal", { checkoutBranch: false });
  const { goalId: gTarget, branch: bTarget } = startLegacyGoal(root, "Carry target goal", { checkoutBranch: false });
  const added = gdd(root, ["finding", "add", "--goal", gSource, "--classification", "defect", "--summary", "Carry me", "--why", "Carry this non-blocking finding to target goal for acceptance test", "--non-blocking", "--affects", "SC-0001"]);
  assert.equal(added.ok, true, JSON.stringify(added));
  const carried = gdd(root, ["finding", "carry", "--goal", gSource, "--node", "FIND-0001", "--to", gTarget]);
  assert.equal(carried.ok, true, JSON.stringify(carried));
  commit(root, "carry finding to active target goal");
  git(root, "checkout", "-qb", bTarget);
  satisfyGoal(root, gTarget);
  git(root, "checkout", "main");
  git(root, "merge", "--ff-only", bTarget);
  git(root, "branch", "-d", bTarget);
  assert.equal(gdd(root, ["goal", "land", "--goal", gTarget]).ok, true);
  commit(root, "before corrupt accept");

  writeFileSync(autonomyPath, "{bad");
  const refusedAccept = gdd(root, ["goal", "accept", "--goal", gTarget, "--approved-by", "Pat"]);
  assert.equal(refusedAccept.code, "unreadable_state");
  const sourceGraph = JSON.parse(readFileSync(join(root, `.gdd/goals/${gSource}/graph.json`), "utf8"));
  const sourceFinding = sourceGraph.nodes.find((n) => n.id === "FIND-0001");
  assert.notEqual(sourceFinding.status, "resolved");
  writeFileSync(autonomyPath, JSON.stringify({ schema_version: "1.0", grant: null, history: [], merge_grant: null, merge_history: [] }, null, 2) + "\n");

  // release deploy --record-deployment must refuse unreadable_state before writing deployment evidence on members.
  const { goalId: gDep, branch: bDep } = startLegacyGoal(root, "Deploy fail-closed goal", { checkoutBranch: false });
  const depRel = gdd(root, ["release", "create", "--name", "Deploy corrupt release", "--goal", gDep]);
  assert.equal(depRel.ok, true);
  const depRelId = depRel.release_id;
  commit(root, "dep rel created");
  git(root, "checkout", "-qb", depRel.release.branch);
  git(root, "checkout", "-qb", bDep, depRel.release.branch);
  satisfyGoal(root, gDep);
  git(root, "checkout", depRel.release.branch);
  git(root, "merge", "--ff-only", bDep);
  git(root, "branch", "-d", bDep);
  assert.equal(gdd(root, ["goal", "land", "--goal", gDep]).ok, true);
  commit(root, "dep member landed");
  assert.equal(gdd(root, ["release", "verify", "--release", depRelId, "--summary", "verified"]).ok, true);
  commit(root, "dep rel verified");
  git(root, "checkout", "main");
  git(root, "merge", "--ff-only", depRel.release.branch);
  git(root, "branch", "-d", depRel.release.branch);
  assert.equal(gdd(root, ["release", "land", "--release", depRelId]).ok, true);
  assert.equal(gdd(root, ["release", "ready", "--release", depRelId]).ok, true);
  commit(root, "dep rel ready");

  writeFileSync(autonomyPath, "{bad");
  const refusedDeploy = gdd(root, ["release", "deploy", "--release", depRelId, "--approved-by", "Pat", "--record-deployment", "--reference", "deploy-corrupt-1"]);
  assert.equal(refusedDeploy.code, "unreadable_state");
  const memberEvents = readFileSync(join(root, `.gdd/goals/${gDep}/events.jsonl`), "utf8");
  assert.ok(!memberEvents.includes("deploy-corrupt-1"));
});

// verifies: B-1d2d9ff1
test("presentation recognizes SMG-NNNN with honest known-source labels and never invents descriptions or owners", (t) => {
  const { root } = initRepo(t);
  assert.equal(SCOPED_MERGE_GRANT_ID.test("SMG-0001"), true);
  assert.equal(SCOPED_MERGE_GRANT_ID.test("SMG-10000"), true);
  assert.equal(SCOPED_MERGE_GRANT_ID.test("SMG-1"), false);
  const { goalId } = startLegacyGoal(root, "Presentation goal", { checkoutBranch: false });

  const granted = gdd(root, ["autonomy", "merge", "grant", "--goal", goalId, "--tier", "local_main", "--approved-by", "Pat"]);
  assert.equal(granted.ok, true);
  const grantedText = gdd(root, ["autonomy", "merge", "grant", "--goal", goalId, "--tier", "local_main", "--approved-by", "Pat"], { text: true });
  assert.ok(grantedText.includes("id: Description unavailable (SMG-0002) — .gdd/autonomy.json scoped\\_merge\\_grants: no usable description recorded"), grantedText);
  assert.ok(!grantedText.includes("(SMG-0002) in "), grantedText);

  const readText = gdd(root, ["autonomy", "--goal", goalId], { text: true });
  assert.ok(readText.includes("Description unavailable (SMG-0002) — .gdd/autonomy.json scoped\\_merge\\_grants: no usable description recorded"), readText);
  assert.ok(readText.includes("Description unavailable (SMG-0001) — .gdd/autonomy.json scoped\\_merge\\_history: no usable description recorded"), readText);

  const revokedText = gdd(root, ["autonomy", "merge", "revoke", "--grant", "SMG-0002"], { text: true });
  assert.ok(revokedText.includes("id: Description unavailable (SMG-0002) — .gdd/autonomy.json scoped\\_merge\\_history: no usable description recorded"), revokedText);

  // Unknown commands, nested unknown containers, and malformed IDs never invent descriptions or owners.
  const goal = { id: goalId, title: "Real goal" };
  const ref = workspaceReferences(root, { goal, extraRecords: responseRecords(granted) });
  assert.equal(responseRecords({ command: "unknown", grant: { id: "SMG-0002", title: "Invented" } }).length, 0);
  assert.equal(responseRecords({ command: "status", nodes: [{ id: "SMG-0002", title: "Invented node" }] }).length, 0);
  assert.equal(responseRecords({ command: "autonomy", unknown: { grant: { id: "SMG-7777", title: "Invented" } } }).length, 0);
  const malformedIds = ["SMG-1", "SMG-abc", "SMG-0001-extra", "SMG-0001/child"];
  for (const id of malformedIds) {
    assert.equal(SCOPED_MERGE_GRANT_ID.test(id), false, id);
    const body = { command: "autonomy", grant: { id }, subject_id: id };
    assert.equal(responseRecords(body).length, 0, id);
    assert.ok(!readableResult(body, ref).includes(`Description unavailable (${id})`), id);
  }
  const literalText = readableResult({ command: "autonomy", grant: { id: "SMG-0002", title: "Invented grant title", goal_id: goalId } }, references(responseRecords({ command: "autonomy", grant: { id: "SMG-0002", title: "Invented grant title", goal_id: goalId } })), goalId);
  assert.ok(literalText.includes("Description unavailable (SMG-0002) — .gdd/autonomy.json scoped\\_merge\\_grants: no usable description recorded"), literalText);
  assert.ok(!literalText.includes("(SMG-0002) in "), literalText);
});
