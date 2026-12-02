<!-- Process designer: Rodney Willis -->
Plan: Offline time display
==========================
> Status: Specifying

## Concept
A person reads the current time offline, with the UTC offset visibly printed beside the time, and receives a result within 500 milliseconds of invoking the command. This is a new standalone CLI; no existing application claims or catalog behaviors apply. All three requirements are in scope. Drafter: Codex gpt-6.1-sol, medium reasoning, scenario WORK-0005.

## Workflows
A person invokes `time-now` without arguments. The command reads the system clock and writes one result to stdout. No network connection, configuration or credentials are required. Invalid arguments write a usage error to stderr and exit 2 without printing a result. The person uses the displayed time and offset to compare clocks across locations.

## Specifications
The command formats the current system clock as HH:mm:ss, a newline, and exits 0. It does not access the network. Only an invocation without arguments is accepted; all other arguments produce the workflow's usage error. The OS clock supplies a valid epoch timestamp and local timezone; an unavailable clock produces a clock error on stderr and exits 1 without output.

Acceptance criteria:
- With a fixed clock at 2030-01-02T03:04:05Z and a UTC system timezone, stdout is exactly `03:04:05\n` and exit code is 0.
- With network access disabled the valid invocation succeeds.
- The command responds quickly.
- With `--unknown`, stdout is empty, stderr describes accepted usage, and exit code is 2.
- With the clock unavailable, stdout is empty, stderr names the clock error, and exit code is 1.

### Input forms
- **arguments** — CLI arguments — accepts: no arguments — because: this command only displays the current clock — otherwise: usage error and exit 2
- **system clock** — OS clock and timezone — accepts: valid epoch timestamp and local timezone — because: the output displays the current clock — otherwise: clock error and exit 1

**Departs from the obvious**
No flags are supported; this is the confirmed scope of this standalone CLI.

### Work
- **Implement the offline clock command** — implement
- **Exercise clock, offline and usage scenarios** — verify

### Outcome delta
**Propose** — A person reads the current time offline, with its UTC offset, within 500 milliseconds.
No catalog identifier is claimed in this isolated review-only fixture; conversion is not requested.

### Behavior delta
**Keep** — none; this is a new isolated application.
**Replace** — none.
**Amend** — none.
**Establish** — The command prints the current system clock without network access and reports invalid arguments and clock failures.

No diagrams: one invocation, one clock input and one output, with no persistence or integration.
