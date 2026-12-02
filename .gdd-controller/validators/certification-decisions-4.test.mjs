// Process designer: Rodney Willis
import assert from 'node:assert/strict';
import test from 'node:test';
import { fixtureDir } from './fixture-temp.mjs';
import { fixtureClock, fixtureControllerArgs } from './session-fixture.mjs';
import { preTargetedCloseFixture } from './legacy-close-fixture.mjs';
import { spawnSync, execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync, symlinkSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { revalidateCompletedRepairs } from './certification-decisions-fixture.mjs';

// verifies: B-79881a88, B-e9f7a55d, B-9eb0f797, B-7ec52ea3
test("completed repair revalidation dispatch 1 repairs satisfied work ready criterion", () => revalidateCompletedRepairs(1, "satisfied", true, "criterion", "ready"));

// verifies: B-79881a88, B-e9f7a55d, B-9eb0f797, B-7ec52ea3
test("completed repair revalidation dispatch 1 repairs satisfied work ready constraint", () => revalidateCompletedRepairs(1, "satisfied", true, "constraint", "ready"));

// verifies: B-79881a88, B-e9f7a55d, B-9eb0f797, B-7ec52ea3
test("completed repair revalidation dispatch 1 repairs satisfied work ready reviewed-work", () => revalidateCompletedRepairs(1, "satisfied", true, "reviewed-work", "ready"));

// verifies: B-79881a88, B-e9f7a55d, B-9eb0f797, B-7ec52ea3
test("completed repair revalidation dispatch 1 repairs satisfied work ready transitive", () => revalidateCompletedRepairs(1, "satisfied", true, "transitive", "ready"));

// verifies: B-79881a88, B-e9f7a55d, B-9eb0f797, B-7ec52ea3
test("completed repair revalidation dispatch 1 repairs accepted goal ready repair", () => revalidateCompletedRepairs(1, "accepted", false, "repair", "ready"));

// verifies: B-79881a88, B-e9f7a55d, B-9eb0f797, B-7ec52ea3
test("completed repair revalidation dispatch 1 repairs accepted goal active repair", () => revalidateCompletedRepairs(1, "accepted", false, "repair", "active"));

// verifies: B-79881a88, B-e9f7a55d, B-9eb0f797, B-7ec52ea3
test("completed repair revalidation dispatch 1 repairs accepted goal done repair", () => revalidateCompletedRepairs(1, "accepted", false, "repair", "done"));

// verifies: B-79881a88, B-e9f7a55d, B-9eb0f797, B-7ec52ea3
test("completed repair revalidation dispatch 1 repairs accepted goal ready criterion", () => revalidateCompletedRepairs(1, "accepted", false, "criterion", "ready"));

// verifies: B-79881a88, B-e9f7a55d, B-9eb0f797, B-7ec52ea3
test("completed repair revalidation dispatch 1 repairs accepted goal ready constraint", () => revalidateCompletedRepairs(1, "accepted", false, "constraint", "ready"));

// verifies: B-79881a88, B-e9f7a55d, B-9eb0f797, B-7ec52ea3
test("completed repair revalidation dispatch 1 repairs accepted work ready repair", () => revalidateCompletedRepairs(1, "accepted", true, "repair", "ready"));

// verifies: B-79881a88, B-e9f7a55d, B-9eb0f797, B-7ec52ea3
test("completed repair revalidation dispatch 1 repairs accepted work active repair", () => revalidateCompletedRepairs(1, "accepted", true, "repair", "active"));

// verifies: B-79881a88, B-e9f7a55d, B-9eb0f797, B-7ec52ea3
test("completed repair revalidation dispatch 1 repairs accepted work done repair", () => revalidateCompletedRepairs(1, "accepted", true, "repair", "done"));

// verifies: B-79881a88, B-e9f7a55d, B-9eb0f797, B-7ec52ea3
test("completed repair revalidation dispatch 1 repairs accepted work ready criterion", () => revalidateCompletedRepairs(1, "accepted", true, "criterion", "ready"));

// verifies: B-79881a88, B-e9f7a55d, B-9eb0f797, B-7ec52ea3
test("completed repair revalidation dispatch 1 repairs accepted work ready constraint", () => revalidateCompletedRepairs(1, "accepted", true, "constraint", "ready"));

// verifies: B-79881a88, B-e9f7a55d, B-9eb0f797, B-7ec52ea3
test("completed repair revalidation dispatch 1 repairs accepted work ready reviewed-work", () => revalidateCompletedRepairs(1, "accepted", true, "reviewed-work", "ready"));
