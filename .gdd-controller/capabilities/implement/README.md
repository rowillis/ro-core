<!-- Process designer: Rodney Willis -->
# Implement

Invoke for the highest-priority ready work item selected by the controller.

- Inputs: one bounded work item, its dependencies, constraints, governing specifications, and the behaviors already recorded for the code being changed (`gdd behaviors --applies-to <path>`).
- Outputs: linked source/artifact changes, updated work status, discovered work or findings, and a captured behavior for each application rule the change establishes or alters.
- Input: code that reads input it does not control names the forms it accepts and refuses, or falls back safely on, everything else, with a test feeding the default branch an unrecognized form (`code-quality-policy.md` rule 17, constitution #14).
- Evidence: local checks appropriate to the change; implementation output alone is not completion evidence.
- Return when: the item is ready for independent verification, blocked, invalidated, or at its retry limit.

The same actor may implement multiple items, but must not independently validate their own completion claims where the policy requires separation.
