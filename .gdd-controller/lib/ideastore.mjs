// Process designer: Rodney Willis
// Where an idea's canonical files live: the working tree by default, or a
// dedicated git ref per idea once a workspace opts into ref storage via
// `.gdd/storage.json`, or — when that file is absent — via a marker in the
// config file every worktree of the same repository shares, so the opt-in is
// visible from a worktree that never wrote its own copy. Every idea-reading
// or idea-writing call in the controller goes through here, so nothing else
// needs to know which mode is active. See controller/ref-storage-policy.md
// and `idea migrate-storage`.
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  ControllerError, appendEventLine, fail, idPattern, listDirectories, mkdirSync, paths,
  readJson, writeJsonAtomic, writeTextAtomic, loadEvents,
} from "./core.mjs";
import { renderIdea } from "./render.mjs";
import { workspaceReferences } from "./presentation.mjs";
import {
  assertSafeRemote, decodeStoredText, listLocalRefHeads, listLocalRefs, listRefs, readCommitsFiles, readEntityFiles, readSharedConfig, renameEntityRef, writeEntityFiles, writeSharedConfig,
} from "./refstore.mjs";

// governs: B-03a81eed, B-d7f8b63d
const IDEA_JSON = "idea.json";
// governs: B-03a81eed, B-d7f8b63d
const IDEA_DOC = "idea.md";
// governs: B-03a81eed, B-d7f8b63d
const IDEA_EVENTS = "events.jsonl";
// governs: B-53499658
const REF_PREFIX = "refs/gdd/ideas/";
// governs: B-53499658
const SHARED_MODE_KEY = "gdd.idea-storage.mode";
// governs: B-53499658
const SHARED_REMOTE_KEY = "gdd.idea-storage.remote";

/**
 * The opt-in as recorded in the config file every worktree of this repository
 * shares, consulted only when this workspace has no local `.gdd/storage.json`
 * — see `storageConfig` below. `readSharedConfig` returns `null` — read here
 * as filesystem mode — when the key is genuinely unset, when `workspace` is
 * not inside a git repository at all, or when the shared config file has been
 * deleted from disk (git's own `--get` reports the same status for that as
 * for an unset key, so `readSharedConfig` cannot and does not tell them
 * apart — see its own comment in `refstore.mjs`). A shared config file
 * present but unreadable or syntactically invalid does throw (`git_command_failed`)
 * instead of becoming this filesystem-mode default. A failure resolving the
 * repository itself is surfaced too, including the failures that print the
 * same text git prints for a workspace that was never a git repository at
 * all — an unreadable `.git` directory, some internal corruption — because
 * `sharedConfigFile` settles absence against the filesystem rather than
 * against that message. Only a workspace with no `.git` at or above it reads
 * as absence.
 */
// governs: B-53499658
function sharedStorageConfig(workspace) {
  const mode = readSharedConfig(workspace, SHARED_MODE_KEY);
  if (mode !== "ref") return { mode: "filesystem" };
  const remote = readSharedConfig(workspace, SHARED_REMOTE_KEY) || "origin";
  return { mode: "ref", remote: assertSafeRemote(remote) };
}

// governs: B-53499658
export function storageConfig(workspace) {
  const path = join(workspace, ".gdd/storage.json");
  if (existsSync(path)) return readJson(path);
  return sharedStorageConfig(workspace);
}

/**
 * Write the shared git-config marker so every worktree of this repository —
 * not only the one that ran `idea migrate-storage` — sees the opt-in through
 * `storageConfig`'s fallback above. The first time a workspace moves to ref
 * storage this runs alongside `enableRefStorage`, which writes the local
 * `.gdd/storage.json`; a later re-run backfills whichever of the two is
 * missing or stale, and calls this alone when only the shared marker needs it.
 */
// governs: B-53499658, B-5fdc7b15
export function writeSharedStorageMarker(workspace, remote) {
  assertSafeRemote(remote);
  writeSharedConfig(workspace, SHARED_MODE_KEY, "ref");
  writeSharedConfig(workspace, SHARED_REMOTE_KEY, remote);
}

/**
 * True when the shared marker already names this exact mode and remote —
 * nothing left to write. Checks the remote key's literal value, not
 * `sharedStorageConfig`'s defensive default for reading it: a caller
 * deciding a workspace's *effective* remote should treat an unset key as
 * "origin", but a caller deciding whether to *write* the marker must not, or
 * a half-written marker — mode set, remote never reached because a prior
 * `writeSharedStorageMarker` died between its two git calls — would read as
 * already matching "origin" and never get repaired.
 */
// governs: B-5fdc7b15
export function sharedStorageMarkerMatches(workspace, remote) {
  return readSharedConfig(workspace, SHARED_MODE_KEY) === "ref"
    && readSharedConfig(workspace, SHARED_REMOTE_KEY) === remote;
}

/** True when the shared config already holds *some* value for either key. Used only to report a marker write as a create vs. a modify; `sharedStorageMarkerMatches` above is what decides whether a write is needed at all. */
// governs: B-5fdc7b15
export function sharedStorageMarkerExists(workspace) {
  return readSharedConfig(workspace, SHARED_MODE_KEY) !== null || readSharedConfig(workspace, SHARED_REMOTE_KEY) !== null;
}

// governs: B-53499658, B-03a81eed, B-1ca3ca5b
const refName = (ideaId) => `${REF_PREFIX}${ideaId}`;

// governs: B-53499658, B-adc57807
export function listIdeaIds(workspace) {
  const config = storageConfig(workspace);
  if (config.mode === "ref") return listRefs(workspace, config.remote, REF_PREFIX).sort();
  return listLocalIdeaIds(workspace);
}

/** Queue listing: never fetches. Filesystem mode uses working-tree dirs; ref mode uses local for-each-ref. */
// governs: none
export function listIdeaIdsLocal(workspace) {
  const config = storageConfig(workspace);
  if (config.mode === "ref") return listLocalRefs(workspace, REF_PREFIX).sort();
  return listLocalIdeaIds(workspace);
}

/**
 * Idea directories sitting in this checkout's working tree right now,
 * regardless of which storage mode `storageConfig` currently reports. This is
 * `listIdeaIds`'s own filesystem-mode lister (below), and also the one `idea
 * migrate-storage` uses to find ideas stranded here: `listIdeaIds` never
 * calls it while ref mode is effective, so a workspace that inherited ref
 * mode from a sibling worktree's shared-marker write — without ever running
 * `idea migrate-storage` itself — can still be holding its own unmigrated
 * ideas here, invisible to every ordinary read once that happens.
 */
// governs: none
export function listLocalIdeaIds(workspace) {
  return listDirectories(paths.ideasRoot(workspace), idPattern("IDEA"));
}

/** Mirrors core.mjs's loadEvents: a bad line is a reported error, not a crash. */
// governs: none
function parseEventLines(text) {
  const events = [];
  const errors = [];
  for (const [index, line] of (text || "").split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    try {
      events.push(JSON.parse(line));
    } catch (error) {
      errors.push(`event line ${index + 1}: ${error.message}`);
    }
  }
  return { events, errors };
}

/** The three files a ref (or, before migration, the working tree) holds for one idea. */
// governs: B-03a81eed, B-d7f8b63d
// governs: B-1d2d9ff1
export function ideaFiles(idea, events, workspace = null) {
  return {
    [IDEA_JSON]: `${JSON.stringify(idea, null, 2)}\n`,
    [IDEA_DOC]: renderIdea(idea, workspace ? workspaceReferences(workspace, { idea }) : null),
    [IDEA_EVENTS]: events.map((event) => `${JSON.stringify(event)}\n`).join(""),
  };
}

// governs: B-03a81eed, B-d7f8b63d
// governs: B-505ee531
export function ideaFilesFromWorkspace(workspace, ideaId) {
  if (!existsSync(paths.idea(workspace, ideaId))) fail("unknown_idea", `no such idea: ${ideaId}`, { idea_id: ideaId });
  // Migration moves stored files, not a new rendering of them. In particular,
  // a renderer upgrade must not make an identical stored document conflict.
  const files = {};
  for (const name of [IDEA_JSON, IDEA_DOC, IDEA_EVENTS]) {
    const path = join(paths.ideaRoot(workspace, ideaId), name);
    try {
      files[name] = decodeStoredText(readFileSync(path), path);
      if (name === IDEA_JSON) JSON.parse(files[name]);
    } catch (error) {
      if (error.code === "ENOENT" && name !== IDEA_JSON) continue;
      fail("unreadable_state", `cannot read ${path}: ${error.message}`, { path });
    }
  }
  return files;
}

// governs: B-d7f8b63d, B-03a81eed
export function sameIdeaFiles(left, right) {
  const keys = new Set([...Object.keys(left || {}), ...Object.keys(right || {})]);
  for (const key of keys) {
    if (String(left?.[key] ?? "") !== String(right?.[key] ?? "")) return false;
  }
  return true;
}

/**
 * An idea's current state, and the base a subsequent `writeIdea` must build
 * on. `fetch: true` — used right before a mutation — pulls the remote's
 * latest first; a plain portfolio read stays local and fast, the same as any
 * other `gdd` read.
 */
// governs: B-53499658
export function readIdea(workspace, ideaId, { fetch = false } = {}) {
  const config = storageConfig(workspace);
  if (config.mode === "ref") {
    const { commit, files } = readEntityFiles(workspace, config.remote, refName(ideaId), { fetch });
    if (!commit) fail("unknown_idea", `no such idea: ${ideaId}`, { idea_id: ideaId });
    return ideaFromRefFiles(ideaId, commit, files);
  }
  if (!existsSync(paths.idea(workspace, ideaId))) fail("unknown_idea", `no such idea: ${ideaId}`, { idea_id: ideaId });
  const { events, errors } = loadEvents(paths.ideaEvents(workspace, ideaId));
  return { idea: readJson(paths.idea(workspace, ideaId)), events, errors, base: null };
}

// governs: B-53499658, B-f97cdf12
function ideaFromRefFiles(ideaId, commit, files) {
  const { events, errors } = parseEventLines(files[IDEA_EVENTS]);
  let parsed;
  try {
    if (!files[IDEA_JSON]) throw new Error("idea.json is missing from the ref");
    parsed = JSON.parse(files[IDEA_JSON]);
  } catch (error) {
    fail("unreadable_state", `cannot read idea.json on ${refName(ideaId)}: ${error.message}`, { idea_id: ideaId });
  }
  return { idea: parsed, events, errors, base: commit };
}

/**
 * A commit never changes, so what one idea ref's commit held is read from git
 * once per process and reused: a command that builds references for many
 * goals (`render`) then costs one `for-each-ref` per goal, not every stored
 * idea's files per goal. A ref that moves names a new commit and is read anew.
 */
// governs: B-f97cdf12
const ideaReadsByCommit = new Map();

/**
 * Hydrate an ordered list of `{ id, commit }` idea entries using cached commit reads
 * and one batched `readCommitsFiles` call for uncached ref commits, isolating errors
 * per entry without caching failures.
 */
// governs: B-f97cdf12, B-5ec44923
function readRefIdeaHeads(workspace, heads) {
  const missingCommits = [];
  const seenMissing = new Set();
  for (const { id, commit } of heads) {
    if (commit == null) continue;
    const key = `${workspace}\0${id}\0${commit}`;
    if (!ideaReadsByCommit.has(key) && !seenMissing.has(commit)) {
      seenMissing.add(commit);
      missingCommits.push(commit);
    }
  }
  const batch = missingCommits.length ? readCommitsFiles(workspace, missingCommits) : new Map();
  return heads.map(({ id, commit }) => {
    try {
      if (commit == null) return { id, read: readIdea(workspace, id) };
      const key = `${workspace}\0${id}\0${commit}`;
      if (!ideaReadsByCommit.has(key)) {
        const entry = batch.get(commit);
        if (!entry) fail("git_command_failed", `missing batched read result for commit ${commit}`, { commit });
        if (!entry.ok) throw entry.error;
        ideaReadsByCommit.set(key, ideaFromRefFiles(id, commit, entry.files));
      }
      return { id, read: structuredClone(ideaReadsByCommit.get(key)) };
    } catch (error) {
      return { id, error };
    }
  });
}

/**
 * Every idea held here, read without fetching, as `{ id, read }` or
 * `{ id, error }` -- the ids and order of `listIdeaIdsLocal`, and each read
 * what `readIdea(workspace, id)` returns or throws. Ref mode reads each ref's
 * commit at most once per process (above) via batched git object reads.
 */
// governs: B-f97cdf12, B-5ec44923
export function readIdeasLocal(workspace) {
  const config = storageConfig(workspace);
  const heads = config.mode === "ref"
    ? listLocalRefHeads(workspace, REF_PREFIX)
      .sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0))
      .map(({ name, commit }) => ({ id: name, commit }))
    : listLocalIdeaIds(workspace).map((name) => ({ id: name, commit: null }));
  return readRefIdeaHeads(workspace, heads);
}

/**
 * Every listed idea sorted by identifier after remote sync/pruning (`listIdeaIds`),
 * hydrating uncached ref commits in one batched git read (`readCommitsFiles`) while
 * throwing on the first failing idea in ID order without caching failures.
 */
// governs: B-53499658, B-adc57807, B-18e49cc7, B-f97cdf12, B-5ec44923
export function readIdeas(workspace) {
  const ids = listIdeaIds(workspace);
  if (!ids.length) return [];
  const config = storageConfig(workspace);
  if (config.mode !== "ref") {
    return ids.map((id) => ({ id, read: readIdea(workspace, id) }));
  }
  const commitById = new Map(listLocalRefHeads(workspace, REF_PREFIX).map(({ name, commit }) => [name, commit]));
  const rows = readRefIdeaHeads(workspace, ids.map((id) => ({ id, commit: commitById.get(id) ?? null })));
  for (const row of rows) {
    if (row.error) throw row.error;
  }
  return rows;
}

/**
 * Persist a captured or mutated idea. `base` is exactly what `readIdea`
 * returned (null for a brand-new idea; in ref mode this also means the ref
 * must not already exist). `events` is exactly what `readIdea` returned;
 * `newEvent`, if given, is appended. This writes the complete new state, not
 * a diff — an idea has few enough fields that there is no partial form.
 */
// governs: B-53499658, B-54900ab2, B-50363cdd
// governs: B-1d2d9ff1
export function writeIdea(workspace, ideaId, { idea, events, newEvent, base }, { actor, now }) {
  const config = storageConfig(workspace);
  const finalEvents = newEvent ? [...events, newEvent] : events;
  if (config.mode === "ref") {
    writeEntityFiles(workspace, config.remote, refName(ideaId), ideaFiles(idea, finalEvents, workspace), {
      base, actor, now, message: newEvent ? newEvent.type : "idea.captured",
    });
    return;
  }
  mkdirSync(paths.ideaRoot(workspace, ideaId), { recursive: true });
  const ideaPath = paths.idea(workspace, ideaId);
  const docPath = paths.ideaDocument(workspace, ideaId);
  const eventsPath = paths.ideaEvents(workspace, ideaId);
  const previous = {
    idea: existsSync(ideaPath) ? readFileSync(ideaPath) : null,
    doc: existsSync(docPath) ? readFileSync(docPath) : null,
    events: existsSync(eventsPath) ? readFileSync(eventsPath) : null,
  };
  try {
    writeJsonAtomic(ideaPath, idea);
    writeTextAtomic(docPath, renderIdea(idea, workspaceReferences(workspace, { idea })));
    if (newEvent) appendEventLine(eventsPath, newEvent);
  } catch (error) {
    try {
      restoreBytes(ideaPath, previous.idea);
      restoreBytes(docPath, previous.doc);
      restoreBytes(eventsPath, previous.events);
    } catch (restoreError) {
      fail("write_failed", `cannot restore ${ideaId} after write failure: ${restoreError.message}`, { path: eventsPath, errno: restoreError.code });
    }
    fail("write_failed", `cannot write ${error.path || eventsPath}: ${error.message}`, { path: error.path || eventsPath, errno: error.code });
  }
}

/**
 * Every former identifier in the workspace, mapped to the idea that now holds
 * it. `former_ids` is controller-written: absent, or an array of unique
 * strings each an idea identifier. Anything else is a corrupted or
 * hand-edited record and refuses `unreadable_state` naming the idea, rather
 * than being matched as a guess. This strict form is for a caller that must
 * know every held identifier -- minting a new one, or a rename's target.
 */
// governs: B-f80ac8e0
export function ideaAliases(workspace, ids = listIdeaIds(workspace)) {
  const { aliases, unreadable } = readIdeaAliases(workspace, ids);
  const [first] = unreadable.values();
  if (first) fail(first.code, first.message, first.details);
  return aliases;
}

/**
 * The aliases every readable idea holds, and beside them each idea whose own
 * record could not be read: `unreadable` maps that idea's identifier to the
 * refusal reading it gave (`unreadable_state` for a record that does not
 * parse or whose `former_ids` is not a list of unique idea identifiers,
 * `unknown_idea` for an idea directory or ref with no record in it,
 * `state_file_conflicted` for one holding a git conflict marker), with
 * `details.idea_id` always naming the idea. One broken record is then one
 * idea's problem, not every idea's. Any other refusal -- a git failure, say --
 * is not about a record and is rethrown, so a transient failure never reads as
 * a broken idea.
 *
 * A conflict marker is about that one record, so it belongs with the other two
 * rather than escaping as the whole command's refusal: a command asked about a
 * healthy idea answers and reports the conflicted sibling as a warning naming
 * the conflict, and a fragment that names the conflicted idea itself still
 * refuses `unreadable_state` carrying `cause: "state_file_conflicted"` and the
 * marker's path, line and git operation.
 */
// governs: B-f80ac8e0
export function readIdeaAliases(workspace, ids = listIdeaIds(workspace)) {
  const pattern = idPattern("IDEA");
  const aliases = Object.create(null);
  const unreadable = new Map();
  for (const ideaId of ids) {
    let formerIds;
    try {
      formerIds = readIdea(workspace, ideaId).idea.former_ids;
      if (formerIds === undefined) continue;
      if (!Array.isArray(formerIds)) {
        fail("unreadable_state", `${ideaId} has a former_ids that is not a list`, { idea_id: ideaId, entry: formerIds });
      }
      const seen = new Set();
      for (const entry of formerIds) {
        if (typeof entry !== "string" || !pattern.test(entry) || seen.has(entry)) {
          fail("unreadable_state", `${ideaId} has a former_ids entry that is not a unique idea identifier: ${JSON.stringify(entry)}`, { idea_id: ideaId, entry });
        }
        seen.add(entry);
      }
    } catch (error) {
      if (!(error instanceof ControllerError) || !UNREADABLE_IDEA_CODES.includes(error.code)) throw error;
      unreadable.set(ideaId, { code: error.code, message: error.message, details: { ...error.details, idea_id: ideaId } });
      continue;
    }
    for (const entry of formerIds) aliases[entry] = ideaId;
  }
  return { aliases, unreadable };
}

// governs: B-f80ac8e0, B-382b77b1
const UNREADABLE_IDEA_CODES = ["unreadable_state", "unknown_idea", "state_file_conflicted"];

/**
 * Move an idea to a new identifier: the new identifier's files are written
 * first, and only when that succeeds is the old removed. Ref mode does both
 * in one atomic, leased push (`renameEntityRef`): either the remote holds the
 * new ref and not the old, or nothing changed. Filesystem mode moves the directory, then writes the
 * new state into it, and moves it back if the write fails.
 */
// governs: B-cd6450e7, B-50363cdd
// governs: B-1d2d9ff1
export function renameIdea(workspace, fromId, toId, { idea, events, newEvent, base }, { actor, now }) {
  const config = storageConfig(workspace);
  if (config.mode === "ref") {
    renameEntityRef(workspace, config.remote, refName(fromId), refName(toId), ideaFiles(idea, [...events, newEvent], workspace), {
      expected: base, actor, now, message: newEvent.type,
    });
    return;
  }
  const fromRoot = paths.ideaRoot(workspace, fromId);
  const toRoot = paths.ideaRoot(workspace, toId);
  if (existsSync(toRoot)) fail("duplicate_idea", `${toId} already exists`, { idea_id: toId, held_by: toId });
  renameSync(fromRoot, toRoot);
  try {
    writeIdea(workspace, toId, { idea, events, newEvent, base: null }, { actor, now });
  } catch (error) {
    try { renameSync(toRoot, fromRoot); }
    catch (restoreError) {
      fail("write_failed", `cannot restore ${fromRoot}: ${restoreError.message}`, { path: fromRoot, errno: restoreError.code });
    }
    throw error;
  }
}

// governs: none
function restoreBytes(path, previous) {
  if (previous === null) {
    rmSync(path, { force: true });
    return;
  }
  writeFileSync(path, previous);
}

/**
 * The ref's current state for one idea, or `{ commit: null, files: {} }` if
 * it has none yet. Used by `idea migrate-storage` on both its branches to
 * check what an idea's ref already holds, before deciding whether to write,
 * skip, or refuse it as a conflict.
 */
// governs: B-03a81eed
export function readIdeaRef(workspace, remote, ideaId) {
  return readEntityFiles(workspace, remote, refName(ideaId), { fetch: true });
}

// governs: B-03a81eed
export function ideaRefExists(workspace, remote, ideaId) {
  return Boolean(readIdeaRef(workspace, remote, ideaId).commit);
}

/**
 * Move one idea's already-canonical filesystem state into a fresh ref. Reads
 * the working tree directly rather than through `readIdea`, which branches on
 * this workspace's effective storage mode: for the already-ref caller below,
 * mode is `ref` right now, so `readIdea` would read the ref, not the
 * working-tree copy this function exists to move; for the first-time caller,
 * mode is still `filesystem` at this exact call, but flips to `ref` moments
 * later when `enableRefStorage` writes it, so `readIdea` would start reading
 * the ref on any later call too. `idea migrate-storage` calls this both
 * before that switch (its first-time path) and after (its already-ref
 * branch, migrating an idea a sibling worktree stranded here).
 */
// governs: B-03a81eed, B-d7f8b63d
export function migrateIdeaToRef(workspace, ideaId, remote, { actor, now }) {
  return writeEntityFiles(workspace, remote, refName(ideaId), ideaFilesFromWorkspace(workspace, ideaId), {
    base: null, actor, now, message: "migrate to ref storage",
  });
}

/**
 * Every former identifier held by an idea on the remote, mapped to the
 * successor's id and files, so `idea migrate-storage` never recreates a ref
 * a rename deleted. Lists with a pruning fetch first. A `former_ids` that is
 * not a list of unique idea identifiers is `unreadable_state`, as in
 * `ideaAliases`.
 */
// governs: B-03a81eed
export function remoteSuccessors(workspace, remote) {
  const pattern = idPattern("IDEA");
  const successors = Object.create(null);
  for (const ideaId of listRefs(workspace, remote, REF_PREFIX)) {
    const { files } = readEntityFiles(workspace, remote, refName(ideaId));
    let formerIds;
    try {
      formerIds = JSON.parse(files[IDEA_JSON]).former_ids;
    } catch (error) {
      fail("unreadable_state", `cannot read idea.json on ${refName(ideaId)}: ${error.message}`, { idea_id: ideaId });
    }
    if (formerIds === undefined) continue;
    if (!Array.isArray(formerIds) || formerIds.some((entry) => typeof entry !== "string" || !pattern.test(entry))) {
      fail("unreadable_state", `${ideaId} has a former_ids that is not a list of idea identifiers`, { idea_id: ideaId, entry: formerIds });
    }
    for (const formerId of formerIds) successors[formerId] = { idea_id: ideaId, files };
  }
  return successors;
}

/**
 * Whether a working-tree copy of a renamed idea is already carried by its
 * successor: the successor's event log begins with every event the local
 * copy holds. Anything else means the local copy recorded something the
 * successor lacks.
 */
// governs: B-03a81eed
export function successorCarries(local, successorFiles) {
  const localEvents = String(local[IDEA_EVENTS] ?? "");
  return localEvents.length > 0 && String(successorFiles[IDEA_EVENTS] ?? "").startsWith(localEvents);
}

/** Removes the working-tree copy once its ref is confirmed written, so nothing reads the now-inert original by accident. */
// governs: B-03a81eed, B-d7f8b63d
export function removeIdeaFromFilesystem(workspace, ideaId) {
  rmSync(paths.ideaRoot(workspace, ideaId), { recursive: true, force: true });
}

/** Switches a workspace to ref-backed idea storage. Call only after every idea has been migrated. */
// governs: B-53499658
export function enableRefStorage(workspace, remote) {
  writeJsonAtomic(join(workspace, ".gdd/storage.json"), { mode: "ref", remote });
}
