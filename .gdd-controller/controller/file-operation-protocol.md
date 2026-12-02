<!-- Process designer: Rodney Willis -->
# File Operation Protocol

Canonical `.gdd` state is written only by `gdd.mjs`. See `command-contract.md` for the command surface and the guarantees it enforces. This document records what that protocol is, so the rules remain reviewable independently of the code that implements them.

Do not hand-edit `.gdd` files, and do not introduce a second writer. The controller is a plain Node.js 22.13+ ES module with no dependencies, no build step, no daemon, and no Python; running it is not a runtime dependency in the sense the process prohibits, it is the process.

Every goal mutation follows the same sequence:

1. Resolve the goal from an explicit `--goal` or `.gdd/context.json`.
2. Read `goal.json`, `graph.json`, and the complete `events.jsonl` before changing anything.
3. Derive the operation ID from the command's intent and the event the stream ended on. If it matches the event already at the head, the command has already been applied: report it and write nothing.
4. Allocate node identifiers from `next_sequences`, reconciled against the identifiers already present; allocate the event ID as one greater than the highest event number.
5. Stamp a UTC RFC 3339 timestamp ending in `Z`.
6. Check the precondition — legal transition, known node, satisfied dependency, resolved authorizing decision — and refuse with a typed code if it does not hold.
7. Apply the smallest valid change, validate the resulting snapshot against its schema, then write the snapshot to a temporary file and rename it into place.
8. Append one compact JSON event line with a trailing newline. If that append fails, restore the previous snapshot bytes so the graph is not left mutated without an event.

Prior event lines are never rewritten. A material human decision is never inferred. Another goal is never overwritten. No shadow state and no phase or gate marker is created. When state is inconsistent or the requested change is ambiguous, the controller refuses and reports the exact conflict rather than guessing.

`surfaces build`, `package`, and `install` write outside `.gdd`. What they write is not state: generated client surfaces, a zip of the process, or a copy of that process in another repository. They carry no event and no idempotency key. Every other rule still applies: temporary file, rename into place, no partial write. `package` refuses if `.gdd-source.json` would be included. `install` never writes that marker, never writes `.gdd/` from the bundle, and never overwrites existing CI, `CODEOWNERS`, Dependabot, or actionlint. See `interface-policy.md` and the distribution section of `command-contract.md`.

Idea mutations follow the same idempotency, timestamp, atomic-write, append-only, and preservation rules against `.gdd/ideas/<IDEA-ID>/idea.json` and `events.jsonl`, validated against `idea.schema.json` and `idea-event.schema.json`. Ideas are resolved from an explicit `--idea`; there is no active-idea pointer. Nested identifiers come from the idea's own `next_sequences`. A promotion writes and validates the new goal before updating the originating idea.
