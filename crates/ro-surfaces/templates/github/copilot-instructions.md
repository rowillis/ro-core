# Repository Instructions (ro-core)

All canonical delivery state lives in `.ro/` and is mutated exclusively through the standalone `ro` binary.
Managed agent surfaces are tracked by SHA-256 digest in `.ro/surfaces-manifest.json`; never overwrite customized or unowned files.
