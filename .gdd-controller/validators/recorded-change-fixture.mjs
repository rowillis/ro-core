// Process designer: Rodney Willis
import "./fixture-temp.mjs";

/**
 * Records `paths` as a source_change implementing `workId` through `node add`,
 * the route that skips the close rules `work done --changed` runs. For a
 * fixture whose subject is what `goal close` or `status` does with a recorded
 * change those rules would refuse at `work done`: close keeps every check, so
 * it still has to catch a change recorded this way. Call it after `work done`,
 * since `work done` asks its rules of every change already recorded.
 */
// governs: none
export function recordChangeDirectly(gdd, root, goalId, workId, paths) {
  const recorded = gdd(root, ["node", "add", "--goal", goalId, "--type", "source_change",
    "--title", paths.length === 1 ? paths[0] : `${paths.length} paths`, "--status", "done",
    "--attr", `paths=${JSON.stringify(paths)}`, "--link-from", `implements|${workId}`]);
  if (!recorded.ok) throw new Error(`node add --type source_change failed: ${JSON.stringify(recorded)}`);
  return recorded;
}
