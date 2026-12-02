// Process designer: Rodney Willis
import { randomUUID } from "node:crypto";

// governs: none
const PROTOCOL = "gdd-node-results/1";

// governs: B-dfe5af0a
function startInstance(active, data, result_id) {
  const parent = data.nesting > 0 ? active[data.nesting - 1] : null;
  if (data.nesting > 0 && !parent) throw new Error("Node result has no active parent");
  if (parent) parent.container = true;
  active.length = data.nesting;
  active.push({ result_id, parent_id: parent?.result_id ?? null, container: false });
}

// governs: B-dfe5af0a, B-35d0eb2d
function terminalResult(active, type, data, ordinal) {
  const instance = active[data.nesting];
  if (!instance) throw new Error("Node terminal result has no start");
  const location = Object.fromEntries(["file", "line", "column"].filter((key) => data[key] !== undefined).map((key) => [key, data[key]]));
  active.length = data.nesting;
  return {
    ordinal, result_id: instance.result_id, parent_id: instance.parent_id,
    title: data.name, nesting: data.nesting,
    runner_type: data.details?.type === "suite" ? "suite" : "test",
    kind: instance.container || data.details?.type === "suite" ? "container" : "test",
    outcome: data.skip ? "skip" : data.todo ? "todo" : type === "test:pass" ? "pass" : "fail",
    location: Object.keys(location).length ? location : null,
    native_id: data.testId === undefined ? null : String(data.testId),
    ...(instance.source_registration === false ? { source_registration: false } : {}),
    diagnostic: data.details?.error ? String(data.details.error.stack ?? data.details.error.message ?? data.details.error) : null,
  };
}

/** Node orders pass/fail events for display, even for concurrent tests.
 * test:complete also describes file wrappers, so consuming both double counts.
 */
// governs: B-dfe5af0a, B-35d0eb2d
export default async function* nodeTestReporter(source) {
  const invocation_id = randomUUID();
  const frame = (event, data) => JSON.stringify({ protocol: PROTOCOL, event, invocation_id, ...data }) + "\n";
  yield frame("start", { node_version: process.version });
  const active = [];
  let registrations = 0;
  let ordinal = 0;
  let summary = null;
  for await (const { type, data } of source) {
    if (summary) throw new Error("Node emitted an event after its final summary");
    if (type === "test:start") {
      startInstance(active, data, String(++registrations));
    } else if (type === "test:pass" || type === "test:fail") {
      // Root cleanup hooks can fail after all started tests have finished.
      // This is a runner-reported result, with no source registration to infer.
      if (!active[data.nesting] && type === "test:fail" && data.nesting === 0
          && data.details?.error?.failureType === "hookFailed") {
        startInstance(active, data, String(++registrations));
        active[data.nesting].source_registration = false;
      }
      yield frame("result", terminalResult(active, type, data, ++ordinal));
    } else if (type === "test:summary" && !data.file) {
      summary = data;
    }
  }
  // A crash or a runner without the supported summary leaves an incomplete stream.
  if (summary) yield frame("complete", { results: ordinal, success: summary.success, totals: summary.counts });
}
