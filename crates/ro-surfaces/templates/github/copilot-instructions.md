# Repository Instructions (ro-core)

All canonical delivery state lives in `.ro/` and is mutated exclusively through the standalone `ro` binary.
Author narrow, present-tense, always-true outcomes (never bundling unrelated guarantees) and short, single-guarantee behaviors with thorough code coverage linked to confirmed outcomes.
Attach `--consequence <text>` to non-blocking findings (`ro finding add`) and verify `ro goal acceptance-report --goal <ID>` (human-readable Markdown, consequences, zero uncovered code paths, zero unlinked behaviors) before human acceptance.
Managed agent surfaces are tracked by SHA-256 digest in `.ro/surfaces-manifest.json`; never overwrite customized or unowned files.
