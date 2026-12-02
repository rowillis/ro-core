// Process designer: Rodney Willis
//
// node .gdd-controller/lib/run-pool.mjs < request.json
//
// Runs the test commands a goal test run hands it, at most `limit` at a time, each
// with stdout and stderr written straight to its own files, and prints one JSON
// array holding each command's exit status and signal in the order given. A
// command that cannot start is reported with its error, and the caller fails the
// run on it. A request that is not exactly { cwd, limit, jobs: [{ file, args,
// stdout, stderr }] } is refused with exit 2 and nothing runs.
import { spawn } from "node:child_process";
import { closeSync, openSync, readFileSync } from "node:fs";

/** The one request shape this runner accepts; anything else runs nothing. */
// governs: B-c8117655
function wellFormed(request) {
  const text = (value) => typeof value === "string" && value.length > 0;
  return request !== null && typeof request === "object" && !Array.isArray(request)
    && text(request.cwd) && Number.isSafeInteger(request.limit) && request.limit >= 1
    && Array.isArray(request.jobs) && request.jobs.every((job) => job !== null && typeof job === "object"
      && text(job.file) && Array.isArray(job.args) && job.args.every((arg) => typeof arg === "string")
      && text(job.stdout) && text(job.stderr));
}

/** One command, its output in its own two files; resolves with how it ended. */
// governs: B-c8117655
function runOne(cwd, job) {
  return new Promise((resolve) => {
    let stdout = null;
    let stderr = null;
    const release = () => {
      if (stdout !== null) closeSync(stdout);
      if (stderr !== null) closeSync(stderr);
      stdout = stderr = null;
    };
    let child;
    try {
      stdout = openSync(job.stdout, "w");
      stderr = openSync(job.stderr, "w");
      child = spawn(job.file, job.args, { cwd, stdio: ["ignore", stdout, stderr] });
    } catch (error) {
      release();
      resolve({ error: error.message });
      return;
    }
    // The child holds its own copies of the two descriptors.
    release();
    let settled = false;
    child.on("error", (error) => { if (!settled) { settled = true; resolve({ error: error.message }); } });
    child.on("close", (code, signal) => { if (!settled) { settled = true; resolve({ exit_code: code, signal }); } });
  });
}

// governs: B-c8117655
async function main() {
  let request;
  try { request = JSON.parse(readFileSync(0, "utf8")); } catch { request = null; }
  if (!wellFormed(request)) {
    process.stderr.write("run-pool: the request is not { cwd, limit, jobs: [{ file, args, stdout, stderr }] }; nothing ran\n");
    process.exitCode = 2;
    return;
  }
  const { cwd, limit, jobs } = request;
  const results = new Array(jobs.length);
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const index = next;
      next += 1;
      results[index] = await runOne(cwd, jobs[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, jobs.length) }, worker));
  process.stdout.write(JSON.stringify(results));
}

// governs: B-c8117655
main().catch((error) => {
  process.stderr.write(`run-pool: ${error?.stack ?? error}\n`);
  process.exitCode = 1;
});
