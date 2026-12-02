// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import fs, { chmodSync, mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join, resolve } from "node:path";
import { repositoryCodeState } from "../lib/repository-state.mjs";
import { listTrackedOrUnignoredFiles } from "../lib/anchors.mjs";

const IS_WIN = process.platform === "win32";

/** Virtualize POSIX-only symlink/FIFO/executable stat entries on win32 and restore on exit. */
function withWin32Entries({ links = new Map(), fifos = new Set(), execs = new Set() }, fn) {
  if (!IS_WIN) return fn();
  const origLstat = fs.lstatSync;
  const origStat = fs.statSync;
  const origReadlink = fs.readlinkSync;
  const origRealpath = fs.realpathSync;
  const withExec = (p, s) => execs.has(String(p)) ? Object.assign(Object.create(Object.getPrototypeOf(s)), s, { mode: s.mode | 0o111 }) : s;
  const fifoStat = () => ({ mode: 0o010644, size: 0, ino: 0, mtimeMs: 0, isFile: () => false, isDirectory: () => false, isSymbolicLink: () => false, isFIFO: () => true });
  const linkStat = (target) => ({ mode: 0o120777, size: target.length, ino: 0, mtimeMs: 0, isFile: () => false, isDirectory: () => false, isSymbolicLink: () => true, isFIFO: () => false });
  const follow = (p) => {
    let cur = String(p);
    for (let depth = 0; depth < 20; depth++) {
      const spec = links.get(cur);
      if (!spec) return cur;
      cur = resolve(dirname(cur), spec.target);
    }
    throw Object.assign(new Error("ELOOP: too many symbolic links encountered"), { code: "ELOOP" });
  };
  fs.lstatSync = function(p, ...a) {
    const key = String(p);
    if (fifos.has(key)) return fifoStat();
    if (links.has(key)) return linkStat(links.get(key).target);
    return withExec(key, origLstat.call(this, p, ...a));
  };
  fs.statSync = function(p, ...a) {
    const key = follow(p);
    if (fifos.has(key)) return fifoStat();
    return withExec(key, origStat.call(this, key, ...a));
  };
  fs.readlinkSync = function(p, ...a) {
    const spec = links.get(String(p));
    if (spec) return spec.target;
    return origReadlink.call(this, p, ...a);
  };
  fs.realpathSync = Object.assign(function(p, ...a) {
    return origRealpath.call(this, follow(p), ...a);
  }, origRealpath);
  syncBuiltinESMExports();
  try { return fn(); }
  finally {
    fs.lstatSync = origLstat;
    fs.statSync = origStat;
    fs.readlinkSync = origReadlink;
    fs.realpathSync = origRealpath;
    syncBuiltinESMExports();
  }
}

function linkFile(path, target, links) {
  if (IS_WIN) { writeFileSync(path, ""); links.set(path, { target }); }
  else symlinkSync(target, path);
}

function linkDir(targetAbs, linkPath, posixTarget) {
  if (IS_WIN) symlinkSync(targetAbs, linkPath, "junction");
  else symlinkSync(posixTarget, linkPath);
}

function fixture() {
  const root = fixtureDir("gdd-repository-state-");
  execFileSync("git", ["init", "-q", root]);
  return root;
}
function state(root) {
  return repositoryCodeState(root, listTrackedOrUnignoredFiles(root));
}
// verifies: B-08aedf05, B-a1038377, B-6a3b650b
test("directory and file links bind target bytes, directory members and the link spelling", () => {
  const root = fixture();
  const links = new Map();
  mkdirSync(join(root, "assets"));
  writeFileSync(join(root, "assets", "a"), "Asset");
  linkDir(join(root, "assets"), join(root, "directory-link"), "assets");
  linkFile(join(root, "file-link"), "assets/a", links);
  withWin32Entries({ links }, () => {
    execFileSync("git", ["-C", root, "add", "."]);
    const original = state(root);
    assert.equal(state(root), original);
    writeFileSync(join(root, "assets", "a"), "Changed");
    assert.notEqual(state(root), original);
    writeFileSync(join(root, "assets", "a"), "Asset");
    assert.equal(state(root), original);
    // Even a gitignored target member is reachable through the directory link.
    writeFileSync(join(root, ".git", "info", "exclude"), "hidden\n");
    writeFileSync(join(root, "assets", "hidden"), "reachable");
    assert.notEqual(state(root), original);
    rmSync(join(root, "assets", "hidden"));
    rmSync(join(root, "file-link"));
    linkFile(join(root, "file-link"), "./assets/a", links);
    assert.notEqual(state(root), original);
  });
});

// verifies: B-08aedf05, B-a1038377, B-6a3b650b
test("dangling and cyclic links retain their text and detect becoming resolvable", () => {
  const root = fixture();
  const links = new Map();
  linkFile(join(root, "dangling"), "missing", links);
  linkFile(join(root, "cycle-a"), "cycle-b", links);
  linkFile(join(root, "cycle-b"), "cycle-a", links);
  linkDir(root, join(root, "directory-cycle"), ".");
  withWin32Entries({ links }, () => {
    const original = state(root);
    assert.equal(state(root), original);
    rmSync(join(root, "cycle-b"));
    linkFile(join(root, "cycle-b"), "cycle-b", links);
    assert.notEqual(state(root), original);
    writeFileSync(join(root, "missing"), "now present");
    assert.notEqual(state(root), original);
  });
});

// verifies: B-08aedf05, B-a1038377, B-6a3b650b
test("tracked deletions, entry kind changes and executable changes stale reviewed code", () => {
  const root = fixture();
  const execs = new Set();
  writeFileSync(join(root, "file"), "original");
  execFileSync("git", ["-C", root, "add", "file"]);
  withWin32Entries({ execs }, () => {
    const original = state(root);
    if (IS_WIN) execs.add(join(root, "file"));
    else chmodSync(join(root, "file"), 0o755);
    assert.notEqual(state(root), original);
    execs.delete(join(root, "file"));
    rmSync(join(root, "file"));
    const deleted = state(root);
    assert.notEqual(deleted, original);
    mkdirSync(join(root, "file"));
    assert.notEqual(state(root), deleted);
  });
});

// verifies: B-08aedf05, B-a1038377, B-6a3b650b
test("gitlinks bind index identity, checkout commit and dirty target files", () => {
  const root = fixture();
  const sub = join(root, "sub");
  mkdirSync(sub);
  execFileSync("git", ["init", "-q", sub]);
  writeFileSync(join(sub, "file"), "one");
  execFileSync("git", ["-C", sub, "add", "."]);
  execFileSync("git", ["-C", sub, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "Fixture"]);
  execFileSync("git", ["-C", root, "add", "sub"], { stdio: "pipe" });
  const original = state(root);
  writeFileSync(join(sub, "file"), "two");
  assert.notEqual(state(root), original);
  writeFileSync(join(sub, "file"), "one");
  execFileSync("git", ["-C", sub, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-qm", "New commit, same bytes"]);
  const newHead = state(root);
  assert.notEqual(newHead, original);
  execFileSync("git", ["-C", root, "add", "sub"], { stdio: "pipe" });
  assert.notEqual(state(root), newHead);
  const checkout = join(root, "checkout");
  renameSync(sub, checkout);
  linkDir(checkout, sub, "checkout");
  const linkedCheckout = state(root);
  execFileSync("git", ["-C", checkout, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-qm", "Linked checkout commit"]);
  assert.notEqual(state(root), linkedCheckout);
  rmSync(sub);
  rmSync(checkout, { recursive: true });
  const absent = state(root);
  mkdirSync(sub);
  assert.notEqual(state(root), absent);
});

// verifies: B-08aedf05, B-a1038377, B-6a3b650b
test("special entries and outside links refuse clearly without reading or blocking", () => {
  const root = fixture();
  const links = new Map();
  const fifos = new Set();
  writeFileSync(join(root, "pipe"), "regular tracked file");
  execFileSync("git", ["-C", root, "add", "pipe"]);
  rmSync(join(root, "pipe"));
  if (IS_WIN) fifos.add(join(root, "pipe"));
  else execFileSync("mkfifo", [join(root, "pipe")]);
  withWin32Entries({ links, fifos }, () => {
    assert.throws(() => state(root), { code: "review_code_state_unsupported" });
    fifos.delete(join(root, "pipe"));
    if (!IS_WIN) rmSync(join(root, "pipe"));
    const outside = fixture();
    linkDir(outside, join(root, "outside"), outside);
    assert.throws(() => state(root), { code: "review_code_state_unsafe" });
    // External files, including tools reached through a directory link, bind bytes.
    writeFileSync(join(outside, "file"), "outside");
    linkFile(join(root, "indirect"), "outside/file", links);
    const original = repositoryCodeState(root, ["indirect"]);
    writeFileSync(join(outside, "file"), "changed");
    assert.notEqual(repositoryCodeState(root, ["indirect"]), original);
  });
});

// verifies: B-08aedf05, B-a1038377, B-6a3b650b
test("canonical state changes remain outside the fingerprint", () => {
  const root = fixture();
  mkdirSync(join(root, ".gdd"));
  writeFileSync(join(root, ".gdd", "goal.json"), "before");
  linkDir(root, join(root, "root-link"), ".");
  const original = state(root);
  writeFileSync(join(root, ".gdd", "goal.json"), "after");
  assert.equal(state(root), original);
});
