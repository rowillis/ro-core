# How to test: Ro-core-hardening-and-acceptance-ux: Resolve All 14 Stream 1 Non-Blocking Findings with Narrow Outcomes and Behaviors (GOAL-2026-12-ro-core-hardening-and-acceptance-ux)

Observed at: 2026-12-02T22:01:20Z
Repository and producing checkout: `/Users/rodneywillis/development/ro-core` (branch `goal/goal-2026-12-ro-core-hardening-and-acceptance-ux`, landing onto `release/rel-2026-12-ro-core-hardening-and-acceptance-ux`)
Source commit: `6ccaf726136f9298eb27ebf698b3e704add46c4f` (CI-verified across Linux/macOS/`windows-latest`; certified at `4d4ea8047149ca5929282dd0bc6e98eda54ee82b`)
Origin: `.gdd/plans/2026-12-ro-core-hardening-and-acceptance-ux.md`; `IDEA-2026-12-ro-core-hardening-and-acceptance-ux`
Goal status: `satisfied`

## Purpose and prerequisites
QA verifies all 14 non-blocking findings from Stream 1 Slices 1–6 (`FIND-0011`–`0013`, `FIND-0008`–`0009`, Slice 4 `FIND-0006`, `FIND-0014`–`0019`, Slice 6 `FIND-0005`–`0006`) across 16 narrow confirmed outcomes (`O-0c7b6d6f` through `O-454ce1de`), backed by 16 new narrow single-guarantee behaviors and 3 amended crate behaviors (`B-21f4df25`, `B-51caa3af`, `B-0bf8e637`).

- **Operating envelope:** macOS, Linux, and Windows (`ubuntu-latest`, `macos-latest`, `windows-latest`), Rust stable toolchain (`--offline --locked`), isolated `tempfile::TempDir` harnesses with zero repo-root GDD surface modifications.
- **Prerequisites:** Compiled binaries via `cargo build --offline --locked --bin ro --bin ro-mcp --bin acp_stub_agent` and workspace suite `cargo test --offline --locked --workspace`.

## 1. Concurrency, locking, index rebuild, and stale-state races (SC-0001)
1. Run `cargo test --offline --locked -p ro-store --test ro_store_contracts os_lock_handles_duration_max_shared_concurrency_and_locked_index_rebuild`.
   - Verifies `Duration::MAX` `OsLockHandle::acquire` without panic, concurrent `acquire_shared` exclusion against exclusive writers, and `RoIndex::rebuild_from_canonical` blocking until unlock and failing with `LockContentionTimeout` (leaving existing SQLite index untouched) when `.store.lock` is held past 5s.
2. Run `cargo test --offline --locked -p ro-integration-tests --test windows_fs shared_os_locks_allow_concurrent_readers_and_exclude_writers`.
   - Verifies `LockFileEx` / `flock` shared vs exclusive locking on both POSIX and Windows (`windows-latest` CI runs `46974517160` and `46976030270`, see `ci-run-evidence.json`).
3. Run `cargo test --offline --locked -p ro-core --test ro_core_engine concurrent_` (`concurrent_work_add_mutations_serialize_without_lost_updates`, `concurrent_goal_accept_stale_race_preserves_receipt_and_records_refusal_event`, `concurrent_decide_resolve_and_certify_verified_stale_races_preserve_receipts_and_emit_refusals`).
   - Verifies `.goals-create.lock -> .goal.lock` serialization and deterministic pre/post-lock precondition checks across `goal.accept`, `decide.resolve`, and `certify.record` (`invalid_state_transition`, preserved `ApprovalReceipt`, `human_action.stale_state_refused` event).

## 2. Duplicate goal refusal, atomic config pins, 32.1.3+ migration, and recursive globs (SC-0002)
1. Run `cargo test --offline --locked -p ro-core --test ro_core_engine duplicate_goal_create_refuses_without_modifying_existing_state migrate_from_gdd_preserves_verified_criteria_and_canonical_goal_status_without_goal_node recursive_glob_patterns_match_across_path_matches_behavior_list_and_audit`.
2. Run `cargo test --offline --locked -p ro-exec --test con04_pinning_and_endpoints config_pin_save_is_atomic_and_slow_drip_loopback_enforces_wall_clock_deadline`.

## 3. Environment allowlist, wall-clock probe deadline, and surface preflight (SC-0003)
1. Run `cargo test --offline --locked -p ro-exec --test con03_exec env_allowlist_refuses_reserved_home_and_path_as_api_key_env`.
2. Run `cargo test --offline --locked -p ro-exec --test con04_pinning_and_endpoints config_pin_save_is_atomic_and_slow_drip_loopback_enforces_wall_clock_deadline`.
3. Run `cargo test --offline --locked -p ro-surfaces --test surface_manager preflight_rejects_empty_generator_version_or_template_id_without_writing_files`.

## 4. Strict harness matching, area casing, run exit codes, silent MCP EOF, and fresh parity binaries (SC-0004)
1. Run `cargo test --offline --locked -p ro-cli --test ro_cli_e2e hardening_strict_harness_area_casing_failed_run_exits_and_mcp_cli`.
2. Run `cargo test --offline --locked -p ro-integration-tests --test parity_32_1_3`.

## Result summary
- Local controller registry run `EVD-0010` (`RUN-20261202T212724Z-6ccaf726`): `passed: true`, `dirty: false`, `registry.pass: 1`.
- Live 3-OS GitHub Actions CI runs `46974517160` (`6ccaf72`) and `46976030270` (`d5f3040`): `conclusion: success` across `ubuntu-latest`, `macos-latest`, and `windows-latest` (`EVD-0027`, `EVD-0028`).
- Independent advisor review (`EVD-0007`–`0009`, `EVD-0011`–`0026`) and certifier review (`REV-0001` / `EVD-0029`, `gemini-4-neon-high`): `verdict: PASS`.
- Non-blocking open notes carried for future reference: `FIND-0006` (probabilistic `concurrent_work_add_mutations_serialize_without_lost_updates` note alongside deterministic race tests) and `FIND-0008` (`path_matches_pattern` check on literal `../` input strings during read-only behavior listing).
