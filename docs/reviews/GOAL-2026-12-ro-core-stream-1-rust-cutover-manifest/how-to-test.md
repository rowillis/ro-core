# How to Test — Slice 4 (`GOAL-2026-12-ro-core-stream-1-rust-cutover-manifest`)

**Goal:** `Ro-core-stream-1-rust-cutover: Manifest-Owned Surface Manager and Cross-Platform Windows/POSIX CI` (`GOAL-2026-12-ro-core-stream-1-rust-cutover-manifest`)  
**Outcome (`O-3d12e5f4`):** `ro-surfaces` manages skill/command templates via SHA-256 manifests tested in `TempDir`, `Cargo.toml` switches to the GitHub `suite-contracts` URL after Checkpoint 2 push, and real GitHub Actions CI passes on Linux, macOS, and `windows-latest` including Batch 1 Windows seams and NTFS edge cases.

## 1. Local Offline Workspace Verification

Run from the repository checkout (offline mode using the pre-warmed `$CARGO_HOME` cache):

```bash
cargo test --offline --locked --workspace
```

Targeted Slice 4 suites:

```bash
cargo test --offline --locked -p ro-surfaces
cargo test --offline --locked -p ro-store
cargo test --offline --locked -p ro-integration-tests --test windows_fs
```

Observed local results on macOS at source commit `2ddd8ade037b379b53f26e9e36f53a410bad6f80`:
- `ro-authority` (`con01_authority`): 11 passed
- `ro-exec` (`con03_exec` + `con04_pinning_and_endpoints`): 17 passed (11 + 6)
- `ro-integration-tests` (`windows_fs`): 5 passed (POSIX symlink/traversal, collision, skip rules, spaces/`#`/`%` paths; Windows NTFS junction/symlink checks run on `windows-latest`)
- `ro-store` (unit + `ro_store_contracts`): 18 passed (1 + 17)
- `ro-surfaces` (`surface_manager`): 10 passed (template packaging, `TempDir` SHA-256 manifest, `surface_hash_drift`, `surface_unowned_conflict`, atomic upgrades, `unknown_surface_target`, case/Unicode collisions, symlink refusal)

## 2. Live 3-OS GitHub Actions CI Verification (`SC-0003` / `SC-0004`)

- **Workflow:** [.github/workflows/ci.yml](../../.github/workflows/ci.yml) (`ubuntu-latest`, `macos-latest`, `windows-latest`, `fail-fast: false`)
- **Verified CI Run:** https://github.com/rowillis/ro-core/actions/runs/46886648709 (`conclusion: success`)
- **Last Source Commit (`<src-sha>`):** `2ddd8ade037b379b53f26e9e36f53a410bad6f80` (`headSha`: `8e61801509218af9f4682547a0f1f8658decec90`; `git diff 2ddd8ade037b379b53f26e9e36f53a410bad6f80..HEAD -- . ':!.gdd'` is empty)
- **Jobs Passed:**
  - `Test (ubuntu-latest)` — `44s`
  - `Test (macos-latest)` — `50s`
  - `Test (windows-latest)` — `1m22s` (exercises Windows `LockFileEx`, `Win32ConinBackend` `CONIN$`, `.cmd`/`.bat` shims, `FILE_FLAG_OPEN_REPARSE_POINT`, and `mklink /J` junction + strict CI symlink assertions in `windows_fs`)
- **Person Attestation:** Recorded in `EVD-0019`–`EVD-0021` (`--approved-by "Rodney Willis"`).

## 3. Bootstrap Surface Isolation Check (`SC-0002`)

```bash
./gdd surfaces check --json
```

Expected: `ok: true`, `rendered: 71`, `drift: []`, `orphans: []`, `nested: []` (with `.github/workflows/gdd.yml` and repo-root GDD 32.1.3 surfaces untouched).
