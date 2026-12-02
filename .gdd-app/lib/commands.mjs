// Process designer: Rodney Willis
// The only route from the app to canonical state. Every state change here is a
// subprocess: `node .gdd-controller/gdd.mjs …`. The app builds argv and renders
// what comes back; eligibility, transitions, authorization and reversal stay
// the controller's to decide.
//
// The allowlist is the mechanism, not a convenience. A denylist would have to
// anticipate every command the controller will ever gain, and a command added
// upstream would arrive reachable. Naming what may run means a new controller
// command is unreachable until someone decides otherwise — and, per plan S2,
// a command this app does not recognise is classified T2 rather than admitted
// at T1, so recognising one later never silently opens an ungated route.
import { execFile, spawnSync } from "node:child_process";
import { closeSync } from "node:fs";
import { join } from "node:path";
import { appendActivityTo, ensureActivityWritable, readActivityBytes } from "./activity.mjs";

/**
 * Read commands, and the flags each may be given. A flag absent from a
 * command's list cannot be passed, which is what stops `--workspace` being
 * redirected or a second command being smuggled in as an argument.
 */
// governs: B-3654a219, B-3fe35cfe, B-02faaa06, B-ea7dd951, B-6d9d1a30, B-74179418
export const READ_COMMANDS = {
  status: ["--goal", "--full"],
  next: ["--goal"],
  audit: ["--all", "--goal"],
  dashboard: [],
  goals: ["--history", "--idea"],
  ideas: ["--history", "--idea"],
  plans: ["--history", "--plan"],
  queue: [],
  bugs: ["--goal"],
  behaviors: ["--outcome", "--applies-to", "--status", "--behavior", "--goal", "--full"],
  repo: [],
  // The screen draws this answer. It does not parse .gdd/models.json itself,
  // and it takes no flag: the app sets --workspace.
  "models show": [],

  // The reads the prototype's screens are drawn from. Each is a read the
  // controller already answers; `--text` is deliberately not admitted on the
  // ones that offer it, because the app renders the JSON and a text answer
  // would have to be parsed back.
  releases: ["--history", "--release"],
  // No --remote: this read takes no approval and a same-origin image can
  // reach it, so where claims are fetched from is the checkout's to decide.
  "release status": ["--release"],
  areas: ["--history"],
  outcomes: ["--area", "--goal", "--status", "--history"],
  "outcome show": ["--outcome"],
  cost: ["--goal", "--release", "--all"],
  "close-attempts": ["--goal", "--since"],
  "session report": ["--session", "--full"],
  "session status": ["--session"],
};

// The three tier names plan S2 ratified. These decide the tier vocabulary
// itself — every classification and every gate sentence is one of these
// values — so they carry the behavior rather than claiming to govern nothing.
// governs: B-7e8782bf
export const TIER_T1 = "T1";
// governs: B-7e8782bf
export const TIER_CONTROLLER = "T2-controller";
// governs: B-7e8782bf
export const TIER_APP = "T2-app";

/**
 * Which authority is stopping the caller, per plan S2 and workflow W1. The
 * two gates are not one gate: the controller refuses `goal accept` without
 * `--approved-by` and the app cannot soften that, while `plan close` takes no
 * such flag and is gated because this app decided to gate it. An approval card
 * states which of the two applies, so the sentence lives here rather than
 * being written twice in an interface.
 */
// The gate sentences are the two-authority split as the operator reads it:
// which of the controller or this app is stopping them, which is exactly what
// B-e8d7bc10 records.
// governs: B-e8d7bc10
export const GATES = {
  [TIER_T1]: null,
  [TIER_CONTROLLER]: "the controller refuses this command without --approved-by naming a person",
  [TIER_APP]: "the controller would run this without asking; this app requires a name on its own authority",
};

/**
 * State-changing commands, each with the flags it may be given and the tier it
 * runs at. Same per-command flag allowlist as the reads above and for the same
 * reason — admitting a command is not admitting arbitrary argv.
 *
 * `--approved-by` appears only on T2-controller entries, because it is only
 * those commands that take it. A T2-app command is gated by this app; the
 * name it collects reaches the controller only on an entry marked `actor`,
 * as the command's `--actor`, so the record it writes names that person.
 */
// governs: B-3654a219, B-7e8782bf, B-67003c84, B-7e60205e, B-02faaa06, B-ea7dd951, B-6d9d1a30
export const WRITE_COMMANDS = {
  // T2 — controller: `--approved-by` is a precondition of the command itself.
    // `--dry-run` lets the app ASK whether a goal is acceptable rather than
  // deriving it from status. A dry run applies nothing, so admitting it
  // widens no authority.
  // `--reviewed` carries the Before you accept digest the screen displayed.
  "goal accept": { tier: TIER_CONTROLLER, flags: ["--goal", "--approved-by", "--dry-run", "--reviewed"] },
  "goal cancel": { tier: TIER_CONTROLLER, flags: ["--goal", "--reason", "--approved-by"] },
  // `goal amend` is the one command whose gate depends on what it is asked to
  // do, not on its name: the controller waives approval for an amendment
  // consisting only of `--trigger` and/or a `--risk` that raises the level,
  // because that narrows what may happen without asking. Deciding that here
  // from the tier alone would put the app in charge of an authorization rule
  // it does not own, so the app asks for a name on every one and lets the
  // controller decide whether it was required.
  "goal amend": {
    tier: TIER_CONTROLLER,
    flags: [
      "--goal", "--title", "--outcome", "--success", "--constraint", "--preserves", "--retires",
      "--amend-success", "--amend-constraint", "--retire-success", "--retire-constraint",
      "--withdraw-retires", "--withdraw-resolves", "--risk", "--trigger", "--approved-by",
      // Admitted so the app can ASK the controller whether this particular
      // amendment needs approval rather than modelling the rule. A dry run
      // applies nothing, so admitting it widens no authority.
      "--dry-run",
    ],
  },
  // `--restart-interval` and `--interval-seconds` are part of answering a
  // spent-round or stretch decision: the answer is what restarts the clock, so
  // an app that can show the decision but not carry its interval back cannot
  // finish the answer the operator gave.
  "decide answer": { tier: TIER_CONTROLLER, flags: ["--goal", "--node", "--choice", "--rationale", "--approved-by", "--restart-interval", "--interval-seconds"] },
  "finding waive": { tier: TIER_CONTROLLER, flags: ["--goal", "--node", "--decision", "--approved-by"] },
  "release deploy": { tier: TIER_CONTROLLER, flags: ["--release", "--approved-by"] },
  "behavior remove": { tier: TIER_CONTROLLER, flags: ["--behavior", "--reason", "--superseded-by", "--goal", "--approved-by"] },
  // The controller refuses this without --approved-by, so the tier is the
  // controller's, not this app's. The four flags are the whole admission:
  // --rung and --rotate repeat, and anything else is argument_not_allowed
  // before a process starts. The app sets --workspace itself.
  "models set": { tier: TIER_CONTROLLER, flags: ["--role", "--rung", "--rotate", "--approved-by"] },
  // Extending a stretch is a person's grant of their own time, and the
  // controller refuses it without a name. `session start` is deliberately not
  // admitted: starting a stretch from a screen that is itself running inside
  // one is not a route this app offers.
  "session resume": { tier: TIER_CONTROLLER, flags: ["--session", "--interval-seconds", "--approved-by"] },

  // T2 — app: no controller flag; consequential enough that this app gates it.
  "plan close": { tier: TIER_APP, flags: ["--plan"] },
  "plan drop": { tier: TIER_APP, flags: ["--plan", "--reason"] },
  "goal close": { tier: TIER_APP, flags: ["--goal", "--changed", "--unaffected", "--deviation"] },
  "goal pause": { tier: TIER_APP, flags: ["--goal", "--reason"] },
  // A slice decision and an emit record who made them: the approver named on
  // the card runs the command as `--actor`, so an undrop line names that
  // person. The emit card needs only `--slice`; the plan states the contract.
  "plan slice": { tier: TIER_APP, flags: ["--plan", "--defer", "--drop", "--undrop", "--reason"], actor: true },
  "plan emit": { tier: TIER_APP, flags: ["--plan", "--slice", "--outcome", "--success", "--title", "--resolves"], actor: true },

  // T1 — executes directly.
  "goal start": { tier: TIER_T1, flags: ["--title", "--outcome", "--success", "--constraint", "--preserves", "--slug", "--risk", "--trigger", "--from-plan", "--from-defect", "--resolves"] },
  "goal resume": { tier: TIER_T1, flags: ["--goal", "--reason"] },
  "goal block": { tier: TIER_T1, flags: ["--goal", "--reason"] },
  "goal switch": { tier: TIER_T1, flags: ["--goal"] },
  "work add": { tier: TIER_T1, flags: ["--goal", "--title", "--kind", "--satisfies", "--depends-on", "--priority", "--capability", "--retry-limit"] },
  "work start": { tier: TIER_T1, flags: ["--goal", "--node"] },
  "work done": { tier: TIER_T1, flags: ["--goal", "--node", "--changed", "--reused"] },
  "work block": { tier: TIER_T1, flags: ["--goal", "--node", "--reason"] },
  "work unblock": { tier: TIER_T1, flags: ["--goal", "--node", "--reason"] },
  "work fail": { tier: TIER_T1, flags: ["--goal", "--node", "--reason"] },
  "work retry": { tier: TIER_T1, flags: ["--goal", "--node"] },
  "evidence record": { tier: TIER_T1, flags: ["--goal", "--subject", "--kind", "--verdict", "--summary", "--reference"] },
  "finding add": { tier: TIER_T1, flags: ["--goal", "--classification", "--summary", "--subject", "--affects", "--behavior", "--non-blocking"] },
  "finding resolve": { tier: TIER_T1, flags: ["--goal", "--node", "--resolution"] },
  "decide request": { tier: TIER_T1, flags: ["--goal", "--question", "--trigger", "--option", "--blocks"] },
  "idea capture": { tier: TIER_T1, flags: ["--title", "--need", "--slug", "--signal", "--question"] },
  "idea park": { tier: TIER_T1, flags: ["--idea", "--reason"] },
  "idea reopen": { tier: TIER_T1, flags: ["--idea", "--reason"] },
  "plan new": { tier: TIER_T1, flags: ["--name", "--concept", "--defect", "--diagnosis"] },
  "plan prototype": { tier: TIER_T1, flags: ["--plan"] },
  "plan specify": { tier: TIER_T1, flags: ["--plan", "--preserves", "--retires"] },
  "release create": { tier: TIER_T1, flags: ["--name", "--goal", "--slug"] },
  "release ready": { tier: TIER_T1, flags: ["--release"] },
  "release cancel": { tier: TIER_T1, flags: ["--release", "--reason"] },
};

// governs: none
export const CONTROLLER = ".gdd-controller/gdd.mjs";

// governs: B-a99cd19c
// Same limit and rationale as the controller's own CERTIFY_MAX_BUFFER
// (.gdd-controller/gdd.mjs): large enough for an ordinary controller answer
// without being unbounded. Node's spawnSync default (1 MB) truncates a
// bigger answer silently, so an explicit ceiling is required either way —
// this just sets it where the controller already sets its own.
export const CONTROLLER_MAX_BUFFER = 20 * 1024 * 1024;

// governs: none
function refuse(code, message, details = {}) {
  return { ok: false, code, message, ...details };
}

/**
 * The tier a command runs at. An unrecognised command is T2-app and never T1:
 * plan S2 requires that adding a controller command upstream cannot silently
 * gain an ungated route here. `Object.hasOwn` rather than a property read,
 * because a plain object resolves inherited names — `toString`, `constructor`,
 * `__proto__` — to something truthy.
 */
// governs: B-3654a219, B-7e8782bf
export function tierOf(command) {
  if (Object.hasOwn(READ_COMMANDS, command)) return TIER_T1;
  if (Object.hasOwn(WRITE_COMMANDS, command)) return WRITE_COMMANDS[command].tier;
  return TIER_APP;
}

/**
 * The sentence naming which authority gates this tier, or null at T1.
 *
 * This selects the words an approval card and `/commands` show an operator
 * about who is demanding a name, which is what B-e8d7bc10 is about — not a
 * neutral lookup.
 */
// governs: B-e8d7bc10
export function gateOf(tier) {
  return Object.hasOwn(GATES, tier) ? GATES[tier] : GATES[TIER_APP];
}

/** The flags a command may be given, or null when it is on no list. */
// governs: B-3654a219, B-02faaa06
export function allowedFlags(command) {
  if (Object.hasOwn(READ_COMMANDS, command)) return READ_COMMANDS[command];
  if (Object.hasOwn(WRITE_COMMANDS, command)) return WRITE_COMMANDS[command].flags;
  return null;
}

/** Whether a command is one this app knows how to gate — not whether it may run. */
// governs: none
export function isAllowed(command) {
  return allowedFlags(command) !== null;
}

/**
 * A person's name, or a refusal. The only rule the app applies to it is that
 * it is a non-empty single-line string: who may approve what is the
 * controller's judgement, not this app's.
 */
// governs: none
export function validApprover(value) {
  if (typeof value !== "string") return refuse("approval_required", "a person's name is required to run this command");
  const name = value.trim();
  if (!name) return refuse("approval_required", "a person's name is required to run this command");
  if (/[\u0000-\u001f\u007f]/.test(name)) return refuse("invalid_approver", "a name cannot contain control characters");
  return { ok: true, name };
}

/**
 * The exact argv a spawn will use. `--workspace` and the trailing
 * `--approved-by` are part of what executes; showing the command without them
 * told the operator something true in spirit and wrong in detail, and "the
 * exact argv shown before it runs" is not a paraphrase.
 *
 * With `approver` given, this returns precisely what `invoke` will spawn — the
 * same expression, so the two cannot drift. Without one, the `--approved-by`
 * pair is simply absent rather than filled with a placeholder: a card is shown
 * before a name exists, and inventing a string to stand where the name will go
 * makes the display differ from the execution in exactly the way this function
 * exists to prevent. What the operator types is appended, and nothing else
 * changes.
 */
// governs: B-3654a219, B-7e60205e, B-02faaa06
export function spawnArgv(workspace, planned, approver = null) {
  const entry = Object.hasOwn(WRITE_COMMANDS, planned.command) ? WRITE_COMMANDS[planned.command] : null;
  const tail = planned.tier === TIER_CONTROLLER && approver !== null
    ? ["--approved-by", approver]
    : entry?.actor && approver !== null ? ["--actor", approver] : [];
  return [join(workspace, CONTROLLER), "--workspace", workspace, ...planned.argv, ...tail];
}

/**
 * The single argv and allowlist check. Shared deliberately: this is both the
 * check an approval card is built from and the check `invoke` makes
 * before it spawns anything, so a command on no list is refused in one place
 * rather than in two that can disagree.
 */
// governs: B-3654a219, B-02faaa06
export function planInvocation(command, args = []) {
  const allowed = allowedFlags(command);
  if (allowed === null) {
    return refuse("command_not_allowed", `${command} is not a command this app may run`, { command });
  }
  const argv = [];
  for (let index = 0; index < args.length; index += 1) {
    const item = String(args[index]);
    if (!item.startsWith("--")) {
      return refuse("argument_not_allowed", `${item} is not a flag`, { command, argument: item });
    }
    if (!allowed.includes(item)) {
      return refuse("argument_not_allowed", `${item} is not accepted by ${command}`, { command, argument: item });
    }
    argv.push(item);
    const value = args[index + 1];
    if (value !== undefined && !String(value).startsWith("--")) {
      argv.push(String(value));
      index += 1;
    }
  }
  const tier = tierOf(command);
  // The static gate for the command. For `goal amend` this is the CONSERVATIVE
  // answer — the controller waives approval for an amendment that only narrows
  // authority, and only a dry run can say which this is. approvals.hold()
  // asks, and overwrites this on the card with the authority that actually
  // applies. Nothing here models that rule.
  const gate = gateOf(tier);
  return { ok: true, command, tier, gate, argv: [...command.split(" "), ...argv] };
}

/**
 * Run one command against `workspace` and return the controller's own JSON,
 * unchanged. A controller refusal is a result, not an exception: the app shows
 * it with its code rather than turning it into an error page, and the refused
 * invocation is recorded like any other.
 *
 * `approvedBy` is required for every tier but T1. At T2-controller the name is
 * passed on as `--approved-by`, which the command itself demands; at T2-app it
 * is recorded in the activity log, and passed as `--actor` on an entry marked
 * `actor` so the controller's own record names the person too.
 */
/**
 * Why a subprocess left no exit code: `{ signal }` naming the signal that
 * ended it, and/or `{ error }` naming the spawn error code (ENOBUFS for an
 * output buffer overflow, ETIMEDOUT, ENOENT). "unknown" only when Node
 * reported neither, so the field is never absent.
 */
// governs: B-b0786803
export function terminationCause(result) {
  const signal = result?.signal || null;
  const error = result?.error ? (result.error.code || result.error.message || "unknown") : null;
  if (!signal && !error) return { error: "unknown" };
  return { ...(signal ? { signal } : {}), ...(error ? { error } : {}) };
}

// `beginInvocation` decides the log preflight, the ordering of subprocess
// against append, and what happens when either fails — so it carries the
// logging behavior as well as the subprocess one. It stops short of running
// anything: it hands back the argv to run and the function that interprets
// and records the result, so the synchronous and the pooled asynchronous
// caller below share one copy of every refusal and every log guarantee
// rather than two expressions that merely agree today.
// governs: B-3654a219, B-b0786803, B-02faaa06, B-1f71bed3, B-c41529e7
function beginInvocation(workspace, command, args, { approvedBy = null, provenance = null } = {}) {
  const planned = planInvocation(command, args);
  if (!planned.ok) return { refusal: planned };
  // Every executed invocation is logged, with no way to ask otherwise. The
  // criterion says "every executed invocation" and an opt-out makes that a
  // default rather than a guarantee: a caller that can suppress a line can
  // suppress the interesting one, and the log's whole value is that it has no
  // exceptions to check for. Noise is the reader's problem — filter by tier —
  // not a reason to let the writer decide what was worth remembering.

  // A dry run applies nothing: the controller computes the outcome, reports
  // what WOULD change, and writes no state. Gating it behind a person's name
  // would mean the app can never ask the controller a question without first
  // interrupting somebody — which is how authorization rules end up copied
  // into the app instead of asked about. It is still logged like any other
  // executed invocation.
  const dryRun = planned.argv.includes("--dry-run");

  let approver = null;
  if (planned.tier !== TIER_T1 && !dryRun) {
    const checked = validApprover(approvedBy ?? "");
    // No subprocess runs, and nothing is logged: an unapproved T2 command is
    // not an invocation that happened, it is one that never started.
    if (!checked.ok) return { refusal: { ...checked, command, tier: planned.tier, gate: planned.gate } };
    approver = checked.name;
  }

  // The log must be provably writable BEFORE the subprocess starts. Appending
  // only afterwards meant a log that could not be opened lost the record of a
  // state change that had already happened — and turned an ordinary controller
  // refusal into an uncaught exception, because the throw replaced the outcome
  // on the way out. Checked here, with nothing yet run, both become a refusal
  // that changes nothing: better to decline to act than to act unrecorded.
  let logHandle;
  let logBefore;
  try {
    logHandle = ensureActivityWritable(workspace);
    // What the log held before the subprocess ran. Truncation keeps the inode,
    // so no identity check can detect it after the fact — the only way to know
    // the earlier entries are gone is to have read them first.
    logBefore = readActivityBytes(logHandle);
  } catch (error) {
    return { refusal: refuse("activity_log_unwritable",
      `the activity log could not be opened, so nothing was run: ${error.message}`,
      { command }) };
  }

  // Built by the same function the card displays from, so "what was shown"
  // and "what ran" cannot drift into two expressions that merely agree today.
  const spawn = spawnArgv(workspace, planned, approver);
  // The command as given, without the controller path and `--workspace` that
  // precede it: the log records what was asked for, and every line would
  // otherwise carry the same two leading entries.
  const argv = spawn.slice(3);
  // Set by `finish` before anything reads it: `record` names the signal or
  // spawn error that explains a missing exit code, which only the result of
  // the run that just happened can say.
  let result = null;

  // Written to the descriptor opened before the subprocess ran, so there is no
  // window between proving the log writable and writing to it. An earlier
  // version closed the descriptor and reopened it here, which let a log that
  // became unwritable in between lose the record of a state change that had
  // already happened.
  // Every path after the spawn returns through `record`, so closing here
  // closes on all of them.
  const record = (outcome, exitCode) => {
    try {
      appendActivityTo(logHandle, workspace, logBefore, {
        command,
        argv,
        tier: planned.tier,
        exit_code: exitCode,
        // With no exit code the entry names why: the signal that killed the
        // subprocess, or the spawn error (ENOBUFS when the output outgrew the
        // buffer). Every entry then states an outcome.
        ...(Number.isInteger(exitCode) ? {} : terminationCause(result)),
        ok: outcome.ok === true,
        code: outcome.ok === true ? null : (outcome.code ?? null),
        provenance: { ...(provenance || {}), approved_by: approver },
      });
    } catch (error) {
      // The subprocess has already run, so the state change is real and
      // cannot be taken back. What must not happen is reporting it as an
      // ordinary outcome while the log has no record of it: the outcome is
      // returned with the failure attached, so a caller that renders it shows
      // the operator that this ran unrecorded.
      return { ...outcome, activity_logged: false, activity_error: error.message };
    } finally {
      closeSync(logHandle);
    }
    return outcome;
  };

  // governs: B-a99cd19c
  // Checked before the empty-stdout and parse checks below: an answer that
  // hit the buffer ceiling arrives truncated, and a truncated answer must
  // never be handed to JSON.parse — that would fail as controller_unparseable
  // and hide the real cause, which is size, not shape.
  const finish = (ran) => {
    result = ran;
    if (result.error) {
      if (result.error.code === "ENOBUFS") {
        return record(refuse(
          "controller_output_too_large",
          `${command} produced more than ${CONTROLLER_MAX_BUFFER} bytes of output`,
          { command, limit: CONTROLLER_MAX_BUFFER },
        ), result.status ?? null);
      }
      return record(
        refuse("controller_spawn_failed", `${command} could not be run: ${result.error.message}`, { command }),
        result.status ?? null,
      );
    }
    if (!result.stdout) {
      return record(
        refuse("controller_silent", `${command} produced no output`, { command, stderr: result.stderr }),
        result.status ?? null,
      );
    }
    // Only an answer the controller printed carries `answered_by`, so a caller
    // can tell the controller's refusal from one this app made before or
    // around the spawn.
    let answer;
    try {
      answer = JSON.parse(result.stdout);
    } catch (error) {
      return record(
        refuse("controller_unparseable", `${command} did not return JSON: ${error.message}`, { command }),
        result.status ?? null,
      );
    }
    return record(answer && typeof answer === "object" && !Array.isArray(answer) ? { ...answer, answered_by: "controller" } : answer, result.status ?? null);
  };
  return { spawn, finish };
}

/** One controller invocation, run and interpreted on this thread. */
// governs: B-a99cd19c, B-1f71bed3
export function invoke(workspace, command, args = [], options = {}) {
  const begun = beginInvocation(workspace, command, args, options);
  if (begun.refusal) return begun.refusal;
  const run = typeof options.spawn === "function" ? options.spawn : spawnSync;
  return begun.finish(run(process.execPath, begun.spawn, {
    encoding: "utf8", maxBuffer: CONTROLLER_MAX_BUFFER,
  }));
}

/**
 * Run one controller invocation without blocking the thread, reporting it in
 * the shape `spawnSync` would have.
 *
 * `execFile` calls a non-zero exit an error; `spawnSync` calls it a status
 * with no error, and every check in `finish` reads it that way. Reporting the
 * exit code as `status` is what keeps a controller refusal — which exits
 * non-zero and prints JSON — from being misread as a failure to run it.
 */
// governs: B-1f71bed3
function runController(spawn) {
  return new Promise((resolve) => {
    execFile(process.execPath, spawn, { encoding: "utf8", maxBuffer: CONTROLLER_MAX_BUFFER },
      (error, stdout, stderr) => {
        if (!error) return resolve({ stdout, stderr, status: 0, error: null, signal: null });
        if (typeof error.code === "number") {
          return resolve({ stdout, stderr, status: error.code, error: null, signal: null });
        }
        resolve({ stdout, stderr, status: null, error, signal: error.signal ?? null });
      });
  });
}

/**
 * Several controller invocations at once, answered in the order they were
 * given.
 *
 * A screen that must ask the controller one question per goal cannot ask them
 * one at a time: the server is single-threaded, so a serial loop over a
 * hundred-odd goals holds every other route for its whole duration — the read
 * does not merely take long, it takes the app down while it runs. Each call
 * goes through the same `beginInvocation` as `invoke`, so the allowlist, the
 * approval gate, the log preflight and every refusal code are the same ones;
 * only the waiting is shared.
 *
 * `concurrency` is a ceiling on controller subprocesses, not a target. The
 * controller is itself process-heavy, so a wide pool trades one slow read for
 * a loaded machine.
 *
 * `shouldStop` bounds the whole set. A caller that asks one question per goal
 * cannot know in advance what that costs, and a read with no bound is a screen
 * that never arrives. When it returns true no further call is started, and
 * every call not started is left `null` — the distinction between an answer
 * and a question never asked is the caller's to report, so this never
 * substitutes an empty answer for one.
 */
// governs: none
export async function invokeAll(workspace, calls, { concurrency = 8, shouldStop = null } = {}) {
  const results = new Array(calls.length).fill(null);
  let next = 0;
  const width = Math.max(1, Math.min(concurrency, calls.length));
  const worker = async () => {
    for (;;) {
      if (shouldStop && shouldStop()) return;
      const index = next;
      next += 1;
      if (index >= calls.length) return;
      const call = calls[index];
      const begun = beginInvocation(workspace, call.command, call.args || [], call);
      results[index] = begun.refusal
        ? begun.refusal
        : begun.finish(await runController(begun.spawn));
    }
  };
  await Promise.all(Array.from({ length: width }, worker));
  return results;
}
