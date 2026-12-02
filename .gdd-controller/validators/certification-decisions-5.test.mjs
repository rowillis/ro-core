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
test("completed repair revalidation dispatch 1 repairs accepted work ready transitive", () => revalidateCompletedRepairs(1, "accepted", true, "transitive", "ready"));

// verifies: B-79881a88, B-e9f7a55d, B-9eb0f797, B-7ec52ea3
test("completed repair revalidation dispatch 2 repairs satisfied goal ready repair", () => revalidateCompletedRepairs(2, "satisfied", false, "repair", "ready"));

// verifies: B-79881a88, B-e9f7a55d, B-9eb0f797, B-7ec52ea3
test("completed repair revalidation dispatch 2 repairs satisfied goal active repair", () => revalidateCompletedRepairs(2, "satisfied", false, "repair", "active"));

// verifies: B-79881a88, B-e9f7a55d, B-9eb0f797, B-7ec52ea3
test("completed repair revalidation dispatch 2 repairs satisfied goal done repair", () => revalidateCompletedRepairs(2, "satisfied", false, "repair", "done"));

// verifies: B-79881a88, B-e9f7a55d, B-9eb0f797, B-7ec52ea3
test("completed repair revalidation dispatch 2 repairs satisfied goal ready criterion", () => revalidateCompletedRepairs(2, "satisfied", false, "criterion", "ready"));

// verifies: B-79881a88, B-e9f7a55d, B-9eb0f797, B-7ec52ea3
test("completed repair revalidation dispatch 2 repairs satisfied goal ready constraint", () => revalidateCompletedRepairs(2, "satisfied", false, "constraint", "ready"));

// verifies: B-79881a88, B-e9f7a55d, B-9eb0f797, B-7ec52ea3
test("completed repair revalidation dispatch 2 repairs satisfied work ready repair", () => revalidateCompletedRepairs(2, "satisfied", true, "repair", "ready"));

// verifies: B-79881a88, B-e9f7a55d, B-9eb0f797, B-7ec52ea3
test("completed repair revalidation dispatch 2 repairs satisfied work active repair", () => revalidateCompletedRepairs(2, "satisfied", true, "repair", "active"));

// verifies: B-79881a88, B-e9f7a55d, B-9eb0f797, B-7ec52ea3
test("completed repair revalidation dispatch 2 repairs satisfied work done repair", () => revalidateCompletedRepairs(2, "satisfied", true, "repair", "done"));

// verifies: B-79881a88, B-e9f7a55d, B-9eb0f797, B-7ec52ea3
test("completed repair revalidation dispatch 2 repairs satisfied work ready criterion", () => revalidateCompletedRepairs(2, "satisfied", true, "criterion", "ready"));

// verifies: B-79881a88, B-e9f7a55d, B-9eb0f797, B-7ec52ea3
test("completed repair revalidation dispatch 2 repairs satisfied work ready constraint", () => revalidateCompletedRepairs(2, "satisfied", true, "constraint", "ready"));

// verifies: B-79881a88, B-e9f7a55d, B-9eb0f797, B-7ec52ea3
test("completed repair revalidation dispatch 2 repairs satisfied work ready reviewed-work", () => revalidateCompletedRepairs(2, "satisfied", true, "reviewed-work", "ready"));

// verifies: B-79881a88, B-e9f7a55d, B-9eb0f797, B-7ec52ea3
test("completed repair revalidation dispatch 2 repairs satisfied work ready transitive", () => revalidateCompletedRepairs(2, "satisfied", true, "transitive", "ready"));
