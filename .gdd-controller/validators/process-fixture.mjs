// Process designer: Rodney Willis
import "./fixture-temp.mjs";
import { spawnSync } from "node:child_process";

// CODEX_SANDBOX_BINARY opts a host run in; it can also be inherited by a
// reviewer that cannot create shared /tmp fixtures or apply a nested sandbox.
// Unknown sandbox contexts are restricted too, rather than guessed safe.
// governs: B-b28401a2
export function hostSandboxSkip(env = process.env) {
  if (env.CODEX_SANDBOX || env.CODEX_SANDBOX_NETWORK_DISABLED) return "host sandbox probes require an unsandboxed test process";
  if (!env.CODEX_SANDBOX_BINARY) return "set CODEX_SANDBOX_BINARY in an unsandboxed host run to enable sandbox probes";
  return false;
}

// Signal zero works even in reviewer profiles that forbid spawning ps.
// Where ps is available, a zombie has already been killed and is not running.
// governs: B-1fd8926a
export function childRunning(pid, kill = process.kill, inspect = spawnSync) {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error("Expected a positive child PID");
  try {
    kill(pid, 0);
  } catch (error) {
    if (error.code === "ESRCH") return false;
    if (error.code === "EPERM") return true;
    throw error;
  }
  if (process.platform === "win32" && inspect === spawnSync) return true;
  const result = inspect("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" });
  // Do not mistake denied inspection for successful cleanup. A live or
  // unreaped child conservatively fails the assertion and is cleaned up.
  if (result.error?.code === "EPERM" || result.error?.code === "EACCES") return true;
  if (result.error) throw result.error;
  if (typeof result.stdout !== "string" || ![0, 1].includes(result.status)) {
    throw new Error(`Cannot inspect child ${pid}: ps exited ${result.status}`);
  }
  const state = result.stdout.trim();
  if (state === "") {
    // Empty inspection is not proof of exit. Confirm a race with the kernel.
    try {
      kill(pid, 0);
    } catch (error) {
      if (error.code === "ESRCH") return false;
      if (error.code === "EPERM") return true;
      throw error;
    }
    return true;
  }
  // One zombie token with only documented macOS/Linux stat modifiers.
  // Unknown text or additional rows cannot prove that the child stopped.
  return !/^Z[+<>AELNSsVWXl]*$/.test(state);
}
