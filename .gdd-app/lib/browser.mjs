// Process designer: Rodney Willis
// Launching the user's default browser is a platform command, not an HTTP
// concern -- kept out of server.mjs so the server stays a server.
import { spawn } from "node:child_process";
import { hostPlatformAdapter, resolvePlatformAdapter } from "../../.gdd-controller/lib/platform.mjs";

/** The platform command that opens a URL in the user's default browser. */
// governs: B-0f0d402e, B-e66944f0
export function browserCommand(url, options = {}) {
  const adapter = Object.hasOwn(options, "platform")
    ? resolvePlatformAdapter(options.platform)
    : hostPlatformAdapter();
  return adapter.browserCommand(url);
}

/**
 * Launch the default browser at `url`, detached so it outlives this process
 * and its own stdio never mixes with the server's. `spawnFn` is injectable
 * so a caller can verify what would run without actually opening a browser.
 */
// governs: B-ee026c9a, B-e66944f0
export function openBrowser(url, options = {}) {
  const { spawnFn = spawn } = options;
  const adapter = Object.hasOwn(options, "platform")
    ? resolvePlatformAdapter(options.platform)
    : hostPlatformAdapter();
  const [command, args] = adapter.browserCommand(url);
  const child = spawnFn(command, args, adapter.detachedSpawnOptions({ detached: true, stdio: "ignore" }));
  child.unref();
  return child;
}
