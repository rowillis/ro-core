// Process designer: Rodney Willis
// The approval card (plan S2, workflow W1): a held invocation that writes
// nothing until a person's name is entered, states which of the two
// authorities is stopping the caller, and is consumed on first resolution.
//
// Single use is structural, not a UI convention. The card is deleted from the
// register the moment it is resolved — before the subprocess runs, not after —
// so a second `approve` on the same card finds nothing to execute. Deleting
// afterwards would leave a window where a repeated request, a double-clicked
// button or a retried POST executes twice, and "twice" for `goal accept` is
// not recoverable by re-running anything.
import { randomUUID } from "node:crypto";
import { TIER_APP, TIER_CONTROLLER, TIER_T1, gateOf, invoke, planInvocation, spawnArgv, tierOf, validApprover } from "./commands.mjs";

/**
 * Commands whose gating authority cannot be known from the name alone.
 *
 * The controller waives approval for a `goal amend` that only narrows
 * authority, and the rule deciding that is private to gdd.mjs. The static tier
 * is the conservative answer — asks for a name that may not be needed — and
 * the real one is asked once a name exists, where a dry run is allowed to run.
 */
// governs: B-e8d7bc10
const RESOLVED_PER_INVOCATION = new Set(["goal amend"]);

/** What is true before anybody is named: this app is the one asking. */
// governs: B-e8d7bc10, B-3654a219
const HELD_GATE = "this app requires a name before it will run this; whether the controller also requires one is asked once you give it";

/**
 * The authority stopping the caller at the moment a card is held.
 *
 * For a command whose authority is resolved per invocation, the controller has
 * refused nothing yet — it has not been asked. The app is the one demanding a
 * name, having declined to guess, and that is what the card says. Every other
 * command carries its static tier, which is already the true answer.
 */
// governs: B-e8d7bc10
function authorityAtHold(planned) {
  if (!RESOLVED_PER_INVOCATION.has(planned.command)) {
    return { gate: planned.gate, authority: planned.tier };
  }
  return { authority: TIER_APP, gate: HELD_GATE };
}

// governs: none
function refuse(code, message, details = {}) {
  return { ok: false, code, message, ...details };
}

/**
 * A register of pending invocations, scoped to one running server. Cards do
 * not outlive the process: an approval is a person deciding now, about what is
 * on their screen now, and a card restored from disk after a restart would be
 * a decision about a workspace that has moved on.
 */
// governs: B-fb3f721a
export function createApprovals({ now = () => new Date().toISOString(), newId = randomUUID } = {}) {
  const cards = new Map();

  /**
   * Hold an invocation. Refuses the same way `invoke` would — a command on no
   * list is refused here too, before a card exists, so an unrunnable command
   * never becomes something a person can be asked to approve.
   */
  /**
   * Hold a T1 invocation for confirmation. A T1 command takes no name, but
   * "the exact argv shown before it runs" has no tier exception, and a
   * `confirmed: true` the CALLER supplies proves only that the caller said so.
   * A card issued here is proof the server displayed the argv, because the
   * server minted the id; confirming quotes that id back.
   *
   * Same register and same single-use deletion as an approval card, so a
   * double-clicked button cannot run a T1 mutation twice either.
   */
  // governs: B-fb3f721a
  const preview = (workspace, command, args = [], provenance = null) => {
    const planned = planInvocation(command, args);
    if (!planned.ok) return planned;
    if (planned.tier !== TIER_T1) {
      return refuse("approval_required", `${command} runs at ${planned.tier}; it needs an approval card, not a preview`, {
        command, tier: planned.tier,
      });
    }
    const id = newId();
    const card = {
      id,
      command,
      tier: planned.tier,
      gate: planned.gate,
      authority: planned.tier,
      argv: planned.argv,
      spawn_argv: spawnArgv(workspace, planned),
      held_at: now(),
      provenance: provenance || {},
    };
    cards.set(id, card);
    return { ok: true, card };
  };

  /**
   * Run a previously previewed T1 invocation. The card is deleted before the
   * subprocess starts, exactly as an approval is.
   */
  // governs: B-fb3f721a
  const confirm = (workspace, id) => {
    const card = cards.get(id);
    if (!card) return refuse("card_not_found", "that confirmation is not pending; it may already have been used");
    if (card.tier !== TIER_T1) {
      return refuse("approval_required", `${card.command} needs a name, not a confirmation`, { command: card.command, tier: card.tier });
    }
    cards.delete(id);
    return invoke(workspace, card.command, card.argv.slice(card.command.split(" ").length), {
      provenance: { ...card.provenance, card: id },
    });
  };

  /**
   * Which authority actually gates this invocation, asked rather than modelled.
   *
   * `goal amend` is T2-controller by name, but the controller waives approval
   * for an amendment that only narrows authority — and the rule deciding that
   * is a private function in gdd.mjs. Rather than copy it (CON-0001) or assert
   * an authority that may be wrong, the app runs the controller's own dry-run
   * and reads the answer: `tightened_without_approval` is the controller
   * saying it would accept this without a name.
   *
   * A dry run changes nothing and needs no approver. If it cannot be read for
   * any reason, the static tier stands — the conservative direction, since it
   * asks for a name that may not be needed rather than waiving one that is.
   */
  // governs: B-e8d7bc10
  const authorityFor = (workspace, command, args) => {
    if (!RESOLVED_PER_INVOCATION.has(command)) return tierOf(command);
    const tier = tierOf(command);
    if (command !== "goal amend" || tier !== TIER_CONTROLLER) return tier;
    const probe = invoke(workspace, command, ["--dry-run", ...args]);
    return probe.ok && probe.event && probe.event.payload
      && probe.event.payload.tightened_without_approval === true
      ? TIER_APP
      : tier;
  };

  // Decides which authority a held card names, which IS the behavior: a card
  // shown before anybody is named must not blame the controller for a refusal
  // it has not made.
  // governs: B-e8d7bc10, B-fb3f721a
  const hold = (workspace, command, args = [], provenance = null) => {
    const planned = planInvocation(command, args);
    if (!planned.ok) return planned;
    if (planned.tier === TIER_T1) {
      return refuse("no_approval_required", `${command} runs at ${TIER_T1}; it takes no approval card`, {
        command, tier: planned.tier,
      });
    }
    const id = newId();
    const card = {
      id,
      command,
      tier: planned.tier,
      // Which authority is stopping the caller RIGHT NOW, which is a different
      // question from which one will refuse the finished command.
      //
      // For `goal amend` the controller has refused nothing at this point — it
      // has not been asked, because asking spawns a subprocess and a card runs
      // nothing before a person is named. The thing actually demanding a name
      // is this app, conservatively, having declined to guess. So the card says
      // T2-app, which is true; saying `T2-controller` names an authority that
      // may well waive it, and the certifier is right that a card shown to a
      // person must not assert that.
      //
      // `approve()` then asks and the named card carries whichever authority
      // really applied.
      ...authorityAtHold(planned),
      authority_resolved: false,
      argv: planned.argv,
      // The exact argv the spawn will use, including `--workspace` and the
      // `--approved-by` the operator is about to supply. The card showed a
      // shorter command before, which is not what "the exact argv shown
      // before it runs" means.
      spawn_argv: spawnArgv(workspace, planned),
      held_at: now(),
      provenance: provenance || {},
    };
    cards.set(id, card);
    return { ok: true, card };
  };

  /** The card, or a refusal — a consumed card is gone, not merely marked. */
  // A consumed card being GONE rather than flagged is what stops one card
  // executing twice, which is SC-0003's second half.
  // governs: B-fb3f721a
  const get = (id) => {
    if (!cards.has(id)) return refuse("card_not_found", `${id} is not a pending invocation`, { card: id });
    return { ok: true, card: cards.get(id) };
  };

  // Held cards only; nothing here has run, and a card that has run is not in
  // the map to be listed.
  // governs: B-fb3f721a
  const pending = () => [...cards.values()];

  /**
   * Discard a card. Runs no subprocess and writes nothing — not to `.gdd`, not
   * to the activity log — because nothing was invoked. The log records what
   * ran; an abandoned card did not run.
   */
  // governs: B-fb3f721a
  const discard = (id) => {
    const found = get(id);
    if (!found.ok) return found;
    cards.delete(id);
    return { ok: true, command: found.card.command, card: id, outcome: "discarded", tier: found.card.tier };
  };

  /**
   * Approve and execute. The name is validated *before* the card is consumed,
   * so a blank name leaves the card usable and the operator can simply type
   * one — a refusal to name a person is not a decision to abandon the action.
   * Everything past that point consumes first and executes second.
   */
  // Asks the controller which authority actually applied, and puts that on the
  // card the operator confirms — the resolution half of B-e8d7bc10.
  // governs: B-e8d7bc10, B-fb3f721a
  const approve = (workspace, id, approvedBy) => {
    const found = get(id);
    if (!found.ok) return found;
    const card = found.card;
    const checked = validApprover(approvedBy ?? "");
    if (!checked.ok) return { ...checked, command: card.command, card: id, tier: card.tier, gate: card.gate };

    // A card held before a name existed could only ever show a PREFIX of what
    // would run: `--approved-by <name>` is part of the argv and the name was
    // not yet known. "The exact argv shown before it runs" means the operator
    // sees the whole line, so naming the person does not execute — it replaces
    // the card with one whose `spawn_argv` is complete, and confirming THAT
    // runs exactly what is displayed.
    const planned = planInvocation(card.command, card.argv.slice(card.command.split(" ").length));
    if (!planned.ok) return planned;

    // Now that a name exists, ask the controller which authority actually
    // applies. Deferred to here rather than to `hold` because asking runs a
    // subprocess, and a card must run nothing before a person is named. The
    // dry run applies nothing, and the operator sees the answer on the card
    // they confirm — so the authority shown is the one that really stopped
    // them, not the conservative guess the static table publishes.
    const authority = authorityFor(workspace, card.command, planned.argv.slice(2));

    cards.delete(id);
    const confirmedId = newId();
    const named = {
      ...card,
      id: confirmedId,
      authority,
      gate: gateOf(authority),
      authority_resolved: true,
      approved_by: checked.name,
      spawn_argv: spawnArgv(workspace, planned, checked.name),
      named_at: now(),
      provenance: { ...card.provenance, card: id, held_at: card.held_at },
    };
    cards.set(confirmedId, named);
    return { ok: true, card: named, awaiting_confirmation: true };
  };

  /**
   * Run a named card. The argv shown on it is complete, so what executes is
   * byte-for-byte what was displayed. Consumed before the subprocess starts,
   * like every other card.
   */
  // governs: B-fb3f721a
  const runNamed = (workspace, id) => {
    const found = get(id);
    if (!found.ok) return found;
    const card = found.card;
    if (!card.approved_by) {
      return refuse("approval_required", `${card.command} has no name on it yet`, { command: card.command, card: id });
    }
    cards.delete(id);
    const result = invoke(workspace, card.command, card.argv.slice(card.command.split(" ").length), {
      approvedBy: card.approved_by,
      provenance: { ...card.provenance, confirmed_card: id },
    });
    return { ...result, card: id, tier: card.tier };
  };

  return { hold, preview, confirm, get, pending, discard, approve, runNamed };
}

/** What an approval card would say about a command, without holding one. */
// Publishes the same authority answer the card carries; a table disagreeing
// with the card is the contradiction B-e8d7bc10 forbids.
// governs: B-e8d7bc10
export function describeGate(command) {
  const tier = tierOf(command);
  // `resolved_per_invocation` says this static answer is the conservative one
  // and the real authority is asked per invocation. Without it the table reads
  // as a promise, and a card that later says `T2-app` contradicts it — the
  // table is not wrong, it is answering a question it cannot answer statically,
  // and it has to say so.
  const resolved = RESOLVED_PER_INVOCATION.has(command);
  if (!resolved) return { command, tier, gate: gateOf(tier), resolved_per_invocation: false };
  // `tier` and `gate` are two spellings of one answer, so they cannot name
  // different authorities in the same record. For a per-invocation command
  // the authority that applies BEFORE anybody is named is this app — the
  // controller has refused nothing because it has not been asked — so the
  // tier says T2-app too. `static_tier` keeps the conservative classification
  // visible without it masquerading as the answer.
  return {
    command,
    tier: TIER_APP,
    gate: HELD_GATE,
    resolved_per_invocation: true,
    static_tier: tier,
  };
}
