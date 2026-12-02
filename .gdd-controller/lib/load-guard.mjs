// Process designer: Rodney Willis
// The root shortcut preloads this module with node --import, before any other
// controller module is read, so a controller a merge across versions left
// unable to load refuses controller_merge_damaged instead of printing the
// loader's stack (B-0d0d972a). lib/merge-guard.mjs describes the damage; when
// the merge damaged that module too, this one names it and the two versions
// itself. It imports node: builtins only, so it loads whatever else the merge
// broke. Only the shortcut imports it: importing it arms it.
// governs: none
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// governs: none
const VERSION = /^\d+\.\d+\.\d+$/;
// governs: B-0d0d972a
const GUARD_PATH = ".gdd-controller/lib/merge-guard.mjs";

/**
 * Whether an error the loader raised before the controller ran says the
 * controller itself is broken: a module that does not parse or link
 * (SyntaxError), or one that is missing.
 */
// governs: B-0d0d972a
function isLoadDamage(error) {
  return error instanceof SyntaxError || error?.code === "ERR_MODULE_NOT_FOUND";
}

/**
 * Whether `argv` asks for help, read as the controller's own dispatch reads it:
 * no arguments at all, `help` first, or `--help` or `-h` as a whole argument
 * anywhere in the arguments, which is what gdd.mjs's own isHelpRequest accepts.
 * Reading only the first argument here would refuse `gdd status --help` in the
 * one checkout that needs it most, the damaged one.
 */
// governs: B-0d0d972a
function asksForHelp(argv) {
  return !argv.length || argv[0] === "help" || argv.some((token) => token === "--help" || token === "-h");
}

/** The last value `argv` gives `--name`, as `--name value` or `--name=value`, or null. */
// governs: none
function flagValue(argv, name) {
  let value = null;
  argv.forEach((token, index) => {
    if (token.startsWith(`--${name}=`)) value = token.slice(name.length + 3);
    else if (token === `--${name}` && index + 1 < argv.length && !argv[index + 1].startsWith("--")) value = argv[index + 1];
  });
  return value;
}

/**
 * Help for a controller that does not load: the damage, and the commands its
 * shipped contract names, read from `manifests/contract.json` because the
 * registry that `help` normally lists is in the modules that failed. Exit 0,
 * so an adopter can still read their way out.
 */
// governs: B-0d0d972a
function damagedHelp(processRoot, argv, refusal) {
  let commands = null;
  let unavailable = null;
  try {
    const listed = JSON.parse(readFileSync(join(processRoot, "manifests/contract.json"), "utf8"))?.commands;
    if (!listed || typeof listed !== "object" || Array.isArray(listed)) throw new Error("it names no commands object");
    commands = Object.keys(listed).sort();
  } catch (error) {
    unavailable = `manifests/contract.json cannot be read: ${error.message}`;
  }
  if (argv.includes("--json")) {
    return `${JSON.stringify({ ok: true, command: "help", commands, ...(unavailable ? { commands_unavailable: unavailable } : {}), controller_merge_damaged: refusal }, null, 2)}\n`;
  }
  return "gdd — the Goal-Driven Development controller\n"
    + "Usage: gdd <command> [flags]\n\n"
    + "This controller does not load, so every command but help and install refuses controller_merge_damaged:\n"
    + `${refusal.message}\n\n`
    + "Repair it with install --from a GDD.zip bundle: the bundle's own controller runs the install.\n\n"
    + (commands ? `Commands (from the controller's manifests/contract.json):\n${commands.map((name) => `  ${name}\n`).join("")}` : `Commands unavailable: ${unavailable}\n`);
}

/**
 * Run `install --from <zip>` with the bundle's own controller, since this one
 * does not load: its `.gdd-controller/` is unpacked into a temporary
 * directory, run with the same arguments, and removed. Resolves to the
 * child's exit code, or to `{ unavailable }` when there is no bundle to run
 * (no --from, an unreadable archive, an entry that leaves the temporary
 * directory, or a bundle without gdd.mjs), which the caller refuses.
 */
// governs: B-0d0d972a
async function installFromBundle(argv) {
  const from = flagValue(argv, "from");
  if (!from) return { unavailable: "install was given no --from bundle, and this controller cannot assemble one" };
  let files;
  try {
    const { readZip } = await import("./zip.mjs");
    files = readZip(resolve(from));
  } catch (error) {
    return { unavailable: `cannot read the bundle ${from}: ${error.message}` };
  }
  if (!Object.hasOwn(files, ".gdd-controller/gdd.mjs")) return { unavailable: `the bundle ${from} holds no .gdd-controller/gdd.mjs` };
  const root = mkdtempSync(join(tmpdir(), "gdd-install-"));
  try {
    for (const [name, bytes] of Object.entries(files)) {
      if (!name.startsWith(".gdd-controller/") || name.endsWith("/")) continue;
      const path = resolve(root, name);
      const inside = relative(root, path);
      if (!inside || inside.startsWith("..") || isAbsolute(inside)) return { unavailable: `the bundle ${from} holds an entry outside its controller: ${name}` };
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, bytes);
    }
    const child = spawnSync(process.execPath, [join(root, ".gdd-controller/gdd.mjs"), ...argv], { stdio: "inherit" });
    if (child.error) return { unavailable: `the bundle's controller did not start: ${child.error.message}` };
    return { status: child.status ?? 2 };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** The `<major>.<minor>.<patch>` that `field` of the JSON file at `path` names, or null. */
// governs: none
function versionAt(path, field) {
  try {
    const version = JSON.parse(readFileSync(path, "utf8"))?.[field];
    return typeof version === "string" && VERSION.test(version) ? version : null;
  } catch {
    return null;
  }
}

/**
 * The damage when lib/merge-guard.mjs itself does not load: its load error
 * and the two versions, read here because the module that compares them is
 * the one that failed. Nothing else is checked.
 */
// governs: B-0d0d972a
function guardDamage(processRoot, workspace, guardError) {
  const installed = versionAt(join(workspace, ".gdd/context.json"), "installed_version");
  const controller = versionAt(join(processRoot, "manifests/bundle.json"), "version");
  const message = "the installed GDD controller was damaged by a merge across versions: "
    + `its merge guard ${GUARD_PATH} does not load (${guardError.message}), so no other file was checked; `
    + `the controller's .gdd-controller/manifests/bundle.json names ${controller ? `GDD ${controller}` : "no version"} `
    + `and this checkout installed ${installed ? `GDD ${installed}` : "no recorded version"} (.gdd/context.json installed_version). `
    + `Reinstall the GDD bundle over it (gdd install --from <GDD.zip> --target ${workspace}, run from a controller that loads) instead of resolving the conflict by hand.`;
  return {
    message,
    details: { installed_version: installed, controller_version: controller, files: [GUARD_PATH], conflict_markers: [], load_error: String(guardError.message) },
  };
}

/**
 * Arm the load guard in an installed controller. A load failure refuses
 * controller_merge_damaged on stdout, exit 1, the way any refusal does,
 * except for help, which answers with the damage and exit 0, and install
 * --from a bundle, which the bundle's own controller runs. The process source
 * builds the controller, so its own load errors print as they are; so does
 * an error that is not a load failure, and a merge guard that fails for a
 * reason other than loading.
 */
// governs: B-0d0d972a
async function arm() {
  const processRoot = dirname(dirname(fileURLToPath(import.meta.url)));
  const workspace = dirname(processRoot);
  if (existsSync(join(workspace, ".gdd-source.json"))) return;
  let describe;
  let held = () => {};
  try {
    const guard = await import("./merge-guard.mjs");
    describe = (error) => guard.describeMergeDamage({ processRoot, workspace, skew: guard.versionSkew(processRoot, workspace), loadError: String(error.message) });
    held = guard.loadGuardArmed;
  } catch (guardError) {
    if (!isLoadDamage(guardError)) throw guardError;
    describe = () => guardDamage(processRoot, workspace, guardError);
  }
  const argv = process.argv.slice(2);
  const armed = (error) => {
    process.removeListener("uncaughtException", armed);
    if (!isLoadDamage(error)) {
      process.stderr.write(`gdd: ${error?.stack || error}\n`);
      process.exitCode = 2;
      return;
    }
    let refusal;
    try {
      const { message, details } = describe(error);
      refusal = { ok: false, code: "controller_merge_damaged", message, details };
    } catch (failure) {
      process.stderr.write(`gdd: ${error.stack}\ngdd: the merge-damage check failed too: ${failure?.stack || failure}\n`);
      process.exitCode = 2;
      return;
    }
    const refuse = (extra = {}) => {
      process.stdout.write(`${JSON.stringify({ ...refusal, details: { ...refusal.details, ...extra } }, null, 2)}\n`);
      process.exitCode = 1;
    };
    if (asksForHelp(argv)) {
      process.stdout.write(damagedHelp(processRoot, argv, refusal));
      process.exitCode = 0;
      return;
    }
    if (argv[0] !== "install") return refuse();
    installFromBundle(argv).then(
      (handed) => (handed.unavailable ? refuse({ install_unavailable: handed.unavailable }) : (process.exitCode = handed.status)),
      (failure) => refuse({ install_unavailable: String(failure?.message || failure) }),
    );
  };
  process.on("uncaughtException", armed);
  held(armed);
}

// governs: B-0d0d972a
await arm();
