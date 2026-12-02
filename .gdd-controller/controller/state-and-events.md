<!-- Process designer: Rodney Willis -->
# State and Events

Canonical goal state is `goal.json`, `graph.json`, and append-only `events.jsonl`. Canonical pre-goal discovery state is `idea.json` and its own append-only `events.jsonl`. Current snapshots are conveniences; events provide audit and recovery history.

Every event conforms to `schemas/event.schema.json` and includes:

- stable event ID;
- goal ID;
- event type;
- UTC timestamp;
- actor;
- operation ID for idempotency;
- structured payload.

Repeated operation IDs must not apply a state mutation twice. Writes use a temporary file plus atomic replacement. An interrupted command either leaves the prior valid snapshot or the complete next snapshot.

The active goal pointer in `.gdd/context.json` is convenience state, never the source of goal correctness.

A goal, idea, or release is named for the month it was created and what it is about — `GOAL-2026-08-ship-the-rate-limiter` — rather than counted, so two branches can create one at the same time without colliding and a merge never renumbers anything. The identifier is settled when the directory is created and never changes afterwards, because it is already in commit messages, branch names, and events by then. Identifiers inside a goal are still counted from that goal's own `graph.json`, which has one writer at a time. See `command-contract.md`.

Beside each snapshot the controller writes a markdown projection of it — `goal.md` next to `goal.json` and `graph.json`, `idea.md` next to `idea.json` — so a person can read the state without parsing it. A projection is output only. It is rewritten in full on every state change, nothing reads it back, and no decision depends on it, so it can be deleted at any time and rebuilt with `gdd render`. It is not an exception to the rule against hand-editing `.gdd`: an edited projection is a false statement about the state beside it, and the next command overwrites it.

Ideas have no active pointer. Idea events use `idea_id`; goal events use `goal_id`. The streams remain separate during promotion, with each side recording the resulting mapping.

Goal transactions take an exclusive per-goal writer lock before reading their snapshots and event stream, and hold it through commit or refusal. A writer waits up to five seconds for a live competing transaction, then refuses `goal_busy` rather than using stale state. Locks are released before child dispatch. A leftover lock is conservatively refused, never reclaimed while another writer may own it. Dry runs create no lock. The integrity audit rejects duplicate event IDs as well as duplicate operation IDs.

`gdd goal repair-event-ids --goal ID` repairs duplicate event IDs only. It validates every event and refuses invalid history or duplicate operation identities (`history_repair_unsafe`). It scans canonical JSON and JSONL records for exact event identities and structured event/reference/link fields, including references from other records; referenced duplicates refuse `ambiguous_event_reference`. Narrative mentions do not select an event identity. Without references, the first occurrence retains its ID and later occurrences receive fresh IDs above the original maximum. Already unique IDs remain unchanged. Every event's actor, timestamp, operation ID and payload stays unchanged, as do evidence links. The atomic event replacement and ordinary snapshot commit share rollback protection. The appended `goal.event-ids-repaired` event records each zero-based position, operation ID and old/new ID mapping. `--dry-run` previews this mapping; repeating the completed operation replays without writing. A history already unique writes nothing. Record verification evidence against the repair's work or finding after checking preservation.

Satisfied and accepted goals admit this exact maintenance operation without reopening. Their `goal.json`, `graph.json` and `goal.md` bytes remain unchanged, including outcome, promises, evidence and acceptance. Before commit the controller recomputes the conservative repair from the transaction's original history and refuses `history_repair_unsafe` if snapshots, mappings, other event fields, command identity, original terminal status or timing writes differ. Only the duplicate IDs and the appended mapping event change. This exception grants no ordinary terminal mutation, cancelled/migrated mutation, ambiguous-reference repair or new replay authority. Failed maintenance writes use the same rollback protection; dry runs and replays write nothing.
