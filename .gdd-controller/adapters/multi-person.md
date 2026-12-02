<!-- Process designer: Rodney Willis -->
# Multi-Person Adapter

Multiple specialists may work concurrently on independent ready nodes. Coordination rules:

- one controller is the canonical writer for goal state and graph transitions;
- each worker receives a bounded node set and returns artifacts, evidence candidates, findings, and discovered work;
- validators do not accept unsupported completion claims from the worker they assess;
- conflicting updates are resolved from current graph state, never by silently overwriting it;
- a human decision is requested only under the shared control policy.

Teams may add routing metadata such as owner or specialty to work-item attributes without changing completion semantics.
