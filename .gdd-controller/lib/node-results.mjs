// Process designer: Rodney Willis
import { fileURLToPath } from "node:url";
import { validateAgainst } from "./schema.mjs";

// governs: none
const PROCESS_ROOT = fileURLToPath(new URL("../", import.meta.url));

// governs: B-4e9647e9
function consumeFrame(state, line) {
  let frame;
  try { frame = JSON.parse(line); } catch { return "malformed NDJSON frame"; }
  const errors = validateAgainst(PROCESS_ROOT, "node-results.schema.json", frame, "Node frame");
  if (errors.length) return errors[0];
  const positions = [frame.ordinal, frame.nesting, frame.location?.line, frame.location?.column];
  if (positions.some((value) => value !== undefined && !Number.isSafeInteger(value))) return "unsafe numeric position";
  if (state.complete) return "frame after completion";
  if (frame.event === "start") {
    if (state.start) return "duplicate start";
    state.start = frame;
    return null;
  }
  if (frame.invocation_id !== state.start?.invocation_id) return "inconsistent invocation identity";
  if (frame.event === "complete") {
    state.complete = frame;
    return null;
  }
  if (frame.ordinal !== state.points.length + 1 || state.ids.has(frame.result_id)) return "invalid ordinal or duplicate result identity";
  state.ids.add(frame.result_id);
  state.points.push({ ...frame, instance_id: `${frame.invocation_id}:${frame.ordinal}` });
  return null;
}

// governs: B-4e9647e9
function validParent(point, byId) {
  if (point.runner_type === "suite" && point.kind !== "container") return false;
  if (point.nesting === 0) return point.parent_id === null;
  const parent = byId.get(point.parent_id);
  if (!parent) return false;
  return parent.kind === "container" && parent.nesting === point.nesting - 1 && parent.ordinal > point.ordinal;
}

// governs: B-4e9647e9
function consistentTotals(points, complete) {
  const cases = points.filter((point) => point.runner_type === "test");
  const outcomes = { pass: 0, fail: 0, skip: 0, todo: 0 };
  for (const point of cases) outcomes[point.outcome] += 1;
  const expected = {
    tests: cases.length, suites: points.length - cases.length,
    topLevel: points.filter((point) => point.nesting === 0).length,
    passed: outcomes.pass, skipped: outcomes.skip, todo: outcomes.todo,
  };
  const totals = complete.totals;
  return complete.results === points.length
    && Object.entries(expected).every(([key, value]) => totals[key] === value)
    && totals.failed + totals.cancelled === outcomes.fail
    && complete.success === !points.some((point) => point.outcome === "fail");
}

// governs: B-4e9647e9
function finishReport(state, truncated) {
  if (truncated) return { reason: "truncated NDJSON frame", completion: "incomplete" };
  if (!state.start || !state.complete) return { reason: "missing completion", completion: "incomplete" };
  const byId = new Map(state.points.map((point) => [point.result_id, point]));
  if (!state.points.every((point) => validParent(point, byId))) return { reason: "invalid parent reference or nesting" };
  if (!consistentTotals(state.points, state.complete)) return { reason: "contradictory completion totals" };
  return null;
}

/** Invalid observations survive only as diagnostics; a partial final frame is never accepted. */
// governs: B-4e9647e9
export function parseNodeReport(text) {
  const state = { points: [], ids: new Set(), start: null, complete: null };
  const invalid = ({ reason, completion = "unreadable" }) => ({ ok: false, code: "results_unreadable", reason, completion, report_validity: "invalid", points: state.points });
  if (typeof text !== "string") return invalid({ reason: "report must be NDJSON text" });
  const lines = text.split("\n");
  lines.pop();
  for (const line of lines) {
    const reason = consumeFrame(state, line);
    if (reason) return invalid({ reason });
  }
  const problem = finishReport(state, !text.endsWith("\n"));
  if (problem) return invalid(problem);
  return { ok: true, invocation_id: state.start.invocation_id, completion: "complete", report_validity: "valid", points: state.points, totals: state.complete.totals, success: state.complete.success };
}
