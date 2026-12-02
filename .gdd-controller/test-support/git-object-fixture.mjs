// Process designer: Rodney Willis
// Simulates a git failure by deleting one object from a fixture repository,
// whether git stored it loose or had already packed it.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

/**
 * Deletes `objectId` from `workspace`'s object store. When the object is not
 * loose, every pack is first exploded into loose objects and removed, so the
 * object can be deleted alone and every other object stays readable.
 */
// governs: none
export function removeGitObject(workspace, objectId) {
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(objectId)) throw new Error(`${JSON.stringify(objectId)} is not a full git object id`);
  const objects = join(workspace, ".git", "objects");
  const loose = join(objects, objectId.slice(0, 2), objectId.slice(2));
  if (!existsSync(loose)) unpackAll(workspace, join(objects, "pack"));
  rmSync(loose);
}

// unpack-objects skips any object the repository already holds, so each pack
// is removed (with its index and sidecars) before its bytes are unpacked.
// governs: none
function unpackAll(workspace, packDir) {
  if (!existsSync(packDir)) return;
  for (const name of readdirSync(packDir).filter((entry) => entry.endsWith(".pack"))) {
    const stem = name.slice(0, -".pack".length);
    const bytes = readFileSync(join(packDir, name));
    for (const sibling of readdirSync(packDir).filter((entry) => entry.startsWith(`${stem}.`))) rmSync(join(packDir, sibling));
    execFileSync("git", ["-C", workspace, "unpack-objects", "-q"], { input: bytes });
  }
}
