# Formal Invariant Proofs — Batch 2A Debt Cleanup

`GOAL-2026-12-ro-batch-2a-debt-cleanup` — Standing Rule 2 formal statements and proofs for all five fixes (`B-945b55cd`, `B-65bcbba4`, `B-74ab0d91`).

---

## I1 — Brace Branch Normalization & All-Branch Confinement Equivalence (`traceability::path_matches_pattern`)

- **Statement:** For every workspace-relative path `p` and glob pattern `pat`:
  1. **Validator–matcher `./` equivalence:** If `validate_applies_to_pattern(pat)` succeeds and `pat` expands via `expand_braces(norm_pat, 256)` to `[b_1, …, b_k]`, then strips of leading `./` per branch agree between `validate_applies_to_pattern` (`check_pattern_confined`) and `path_matches_pattern`: `path_matches_pattern(p, b_i)` matches `p` if and only if `path_matches_pattern(p, pat)` matches `p` (via branch `i`).
  2. **All-branch confinement monotonicity:** If ANY expanded branch `b_j` of `expand_braces(norm_pat, 256)` is empty after `strip_leading_dot_slashes(b_j.trim()).trim()` OR fails `is_pattern_confined(cleaned_j)`, then `path_matches_pattern(p, pat) == false` for all paths `p`.
- **Proof:**
  - `validate_applies_to_pattern` (`crates/ro-core/src/traceability.rs:1082-1106`) trims `pat`, rejects empty/NUL, normalizes `\` to `/`, checks `check_pattern_confined` on the unexpanded pattern, expands braces with limit `256`, and calls `check_pattern_confined` on every branch `b_i` (rejecting empty stripped strings and `!is_pattern_confined(stripped)`).
  - `path_matches_pattern` (`crates/ro-core/src/traceability.rs:1147-1174`) normalizes `rel_path` and `pattern`, rejects `norm_path.is_empty() || norm_pat.is_empty() || !is_pattern_confined(norm_pat)`, expands `expand_braces(norm_pat, 256)`, and runs a fail-closed loop over every `branch` computing `cleaned = strip_leading_dot_slashes(branch.trim()).trim()`. If ANY `cleaned.is_empty() || !is_pattern_confined(cleaned)`, the function returns `false` immediately before evaluating `single_pattern_matches`. Otherwise every `cleaned` in `normalized_branches` matches what `single_pattern_matches` would see if branch `b_i` were passed standalone, establishing equivalence and all-branch confinement. QED.

---

## I2 — Lossless Preservation of Leading Spaces in Detached Git Worktree Prefix (`acp::with_detached_git_worktree`)

- **Statement:** Whenever `workspace_root` lies inside a git subdirectory `rel_prefix` whose first path character is ASCII whitespace `' '` (for example `" sub"` on POSIX/macOS/Windows NTFS), `with_detached_git_worktree` strips only trailing CR/LF line terminators from `git rev-parse --show-prefix` stdout, so `target_ws == wt_path.join(" sub/")` equals the exact checked-out subdirectory rather than trimming the leading space into `"sub/"`.
- **Proof:**
  - `git rev-parse --show-prefix` terminates its single output line with `\n` (or `\r\n`) while emitting directory characters verbatim inside a single repo-root-relative path ending in `/`.
  - `.trim_end_matches(['\r', '\n'])` (`crates/ro-cli/src/acp.rs:1995-2002`) removes elements strictly from the set `{'\r', '\n'}` at the right end of stdout and never inspects or modifies leading characters (`' '`, UTF-8 bytes, etc.).
  - Therefore any leading space in a git subdirectory path is preserved identically to `head_attestation_matches` (`crates/ro-core/src/engine.rs:4907-4910`). Note: Windows NTFS permits leading spaces in directory names (unlike trailing spaces/dots), so `wt_path.join(rel_prefix)` resolves identically across all 3 CI OSes. QED.

---

## I3 — Migration `applies_to` Canonical Trim Equivalence (`migrate::migrate_from_gdd`)

- **Statement:** For every legacy behavior JSON entry accepted by `migrate_from_gdd`:
  1. Every persisted element `s` in `BehaviorRecord.applies_to` satisfies `s == s.trim()` and `validate_applies_to_pattern(&s).is_ok()`.
  2. Invalid padded or unconfined patterns still fail with `CoreError::MigrationSourceInvalid`.
  3. Runtime matching behavior is unchanged (`path_matches_pattern(p, raw) == path_matches_pattern(p, raw.trim())` for every `p`).
- **Proof:**
  - In `crates/ro-core/src/migrate.rs:712-725`, every string `pat` from `str_vec(&obj, "applies_to")` is validated by `validate_applies_to_pattern(pat)` before pushing `pat.trim().to_string()`. Because `validate_applies_to_pattern` starts with `let trimmed = pattern.trim();` and rejects empty/NUL/malformed/unconfined forms, pushing `pat.trim()` preserves validity and guarantees `s == s.trim()` in canonical `.ro/behaviors/<id>.json` and `ro-index.sqlite`. Since `path_matches_pattern` already begins with `pattern.trim()`, matching semantics remain invariant. QED.

---

## I4 — `diff.relative` Configuration Independence in `.ro/`-Only Commit Standing (`engine::head_attestation_matches`)

- **Statement:** Regardless of whether the user or repository git config sets `diff.relative=true` or `diff.relative=false`, when `workspace_root` sits at repo-root-relative prefix `rel_prefix` (`git rev-parse --show-prefix`), `head_attestation_matches` compares repo-root-relative diff paths (`rel_prefix.ro/...`) against `ro_prefix = format!("{rel_prefix}.ro/")` cleanly: commits touching only files inside `rel_prefix/.ro/` return `true`, and commits touching any file outside `rel_prefix/.ro/` (including sibling directories, parent directories, or renames into `rel_prefix/.ro/`) fail closed returning `false`.
- **Proof:**
  - Passing `-c core.quotePath=false -c diff.relative=false` on the `git diff` invocation (`crates/ro-core/src/engine.rs:4914-4930`) overrides both repo and global `diff.relative` config keys for that single child process (`git -c key=value` takes highest git config precedence).
  - Thus `git diff --name-only --no-renames -z` ALWAYS emits repo-root-relative unquoted NUL-delimited paths, in the exact same coordinate frame as `git rev-parse --show-prefix` (`rel_prefix`), eliminating false-negative refusals under `diff.relative=true` while preserving fail-closed rejection for all non-`.ro/` paths and renames. QED.

---

## I5 — Exhaustive Disposable Lock Exclusion in Test Repositories (`.ro/*.lock` & `.ro/**/*.lock`)

- **Statement:** Across test repositories that write `.ro/ro-index.sqlite*\n.ro/*.lock\n.ro/**/*.lock\n` (or `**/ro-index.sqlite*\n**/.ro/*.lock\n**/.ro/**/*.lock\n` for nested subdir repos), every disposable lock file created by `ro-store` / `ro-core` (`ro-index.sqlite*`, `.ro/.store.lock`, `.ro/.goals-create.lock`, `.ro/goals/<ID>/.goal.lock`, etc.) is ignored by `git add -A` / `git add .`, so `git -c core.quotePath=false ls-files` tracks zero SQLite index files and zero `.ro/**/*.lock` files.
- **Proof:**
  - Lock file paths inside `.ro/` fall into two depths: top-level locks `.ro/<name>.lock` (e.g., `.store.lock`, `.goals-create.lock`) and nested goal/resource locks `.ro/<subpath>/<name>.lock` (e.g., `.ro/goals/<ID>/.goal.lock`).
  - Gitignore pattern `.ro/*.lock` matches every top-level `.ro/<name>.lock`, `.ro/**/*.lock` matches every nested lock inside `.ro/`, and `.ro/ro-index.sqlite*` matches SQLite main/WAL/SHM files (`**/ro-index.sqlite*`, `**/.ro/*.lock`, `**/.ro/**/*.lock` extend the same closure to repository subdirectories).
  - Because `git add` never stages ignored untracked files, `git ls-files` remains empty of SQLite and lock files, preventing cross-platform Windows unlink errors during `git reset --hard` or branch checkouts. QED.
