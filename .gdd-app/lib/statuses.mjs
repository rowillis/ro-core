// Process designer: Rodney Willis
// What a status *means* belongs to the controller; how it is *drawn* belongs
// here. So this module imports the controller's transition tables at runtime and
// never transcribes them — a copy drifts the moment the controller gains a
// status, and every such drift so far has been a silent miscount rather than an
// error, because an unnamed status simply renders as nothing in particular.
// The vocabulary reduction and the tone table both live in tones.mjs, which
// builds the table from the controller's own statuses at import. Imported once
// and re-exported, so callers have one place to ask and there is one table.
import { TONES, buildTones, controllerStatuses, groupingDrift, ungrouped } from "./tones.mjs";

export { TONES, controllerStatuses };

/**
 * Fails at import if the tone table and the controller's vocabulary disagree in
 * either direction — a controller status with no tone, or a tone for a status
 * the controller cannot write.
 *
 * The tone table cannot be derived: "satisfied is good" and "blocked is held"
 * are presentation decisions that appear nowhere in `transitions.mjs`, and no
 * amount of importing produces a colour. What CAN be removed is the table's
 * authority over the vocabulary — the controller is the only source of which
 * statuses exist, this check runs at module load rather than in a test, and a
 * drifted table stops the app instead of quietly rendering a status as nothing
 * in particular. Loud beats tidy: the failure names the statuses.
 */
// governs: B-94c9b8c2
export function assertTonesMatchController(statuses = controllerStatuses()) {
  const vocabulary = new Set(statuses);
  // Rebuilt from the vocabulary being checked rather than read from the table
  // built at import: passing a hypothetical vocabulary and then inspecting the
  // real table answers a different question than the one asked.
  const toned = new Set(Object.keys(buildTones([...vocabulary])));
  const untoned = [...vocabulary].filter((status) => !toned.has(status));
  const unknown = [...toned].filter((status) => !vocabulary.has(status));
  // The authored groupings drift in BOTH directions, and deriving the keys
  // catches neither. A status renamed or removed leaves a name grouped here
  // pointing at nothing. A status GAINED lands in the table automatically,
  // takes the catch-all tone, and renders as plausible live work that nobody
  // judged — which is the quieter of the two and the reason `ungrouped` exists.
  const stale = groupingDrift([...vocabulary]);
  const unjudged = ungrouped([...vocabulary]);
  if (untoned.length || unknown.length || stale.length || unjudged.length) {
    const parts = [];
    if (untoned.length) parts.push(`the controller can write ${untoned.join(", ")} but the app gives it no tone`);
    if (unknown.length) parts.push(`the app names ${unknown.join(", ")}, which the controller cannot write`);
    if (unjudged.length) parts.push(`the controller can write ${unjudged.join(", ")} and no grouping says what it means — it would draw as ordinary live work unjudged`);
    parts.push(...stale);
    throw new Error(`the app's status tones have drifted from the controller: ${parts.join("; ")}`);
  }
}

/**
 * Statuses the controller can write that the app cannot name. Takes an explicit
 * list so the check itself is testable against a status that does not exist yet.
 */
// governs: B-94c9b8c2
export function toneDrift(statuses = controllerStatuses()) {
  return statuses
    .filter((status) => !TONES[status])
    .map((status) => `${status} is a status the controller can write and the app has no tone for it`);
}
