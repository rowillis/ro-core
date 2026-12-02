<!-- Process designer: Rodney Willis -->
# One job per step

Each step has one job, one input and one hand-off. The owner is a person, the controller, or one of the five existing agent roles; these step names do not add runtime roles or change model selection. The ladder, rotation and fallback rules in [Model Assignment Policy](model-assignment-policy.md) still apply.

## Role sentences

- **tasker:** Your one job is to carry out the assigned mechanical action through the controller and report its result; never edit repository files yourself or make a reserved human decision.
- **coder:** Your one job is to complete the assigned production action, writing tests before code and making them pass when behavior changes; never treat your own passing test runs as independent evidence.
- **planner:** Your one job is to turn the assigned need into a bounded, checkable plan through the controller; never implement the plan or invent a human approval.
- **advisor:** Your one job is to judge the assigned work independently against its criteria and controller gate results, or review the assigned plan; never repair the repository or replace the gates with a whole-suite rerun.
- **certifier:** Your one job is to judge whether the process was followed and every result relied on traces to controller-produced evidence; never run tests or test runners, repair the repository, or fill an evidence gap yourself.

The coordinator is a tasker assignment: its one job is to dispatch the action and role named by the controller, never to do that role’s work. Git commands named by the lander are a separate driver action performed by a person or an authorized tasker/coordinating session; they confer no permission to remove unmerged or unowned state. Deployment requires actual human authorization.

## Steps, inputs and hand-offs

| Step | Owner | Input | One job | Hand-off |
| --- | --- | --- | --- | --- |
| 1. Capturer | planner | Person’s stated need | Record the need in the person’s words with a title. | Idea |
| 2. Challenger | planner | Idea and available evidence | Test whether the idea is worth doing; distinguish supported, uncertain and contradicted claims. | Evaluation and recommendation, not a decision |
| 3. Refiner | planner | Idea, evaluation and actual authorized answers | Revise the idea within the accepted intent. | Revised idea |
| 4. Concept writer | planner | Need and intended outcomes | State purpose, boundaries and architecture. | Concept |
| 5. Workflow writer | planner | Concept and actor needs | Describe who does what, what they see and where authority sits. | Workflows |
| 6. Specifier | planner | Reviewed workflows and governing behaviors | Make acceptance criteria, inputs, work and outcome/behavior deltas checkable. | Specifications |
| 7. Plan reviewer | advisor | Draft plan, originating need and live code | Check the plan independently and report substantive faults without editing it. | Plan review and findings |
| 8. Approver | person | Fully drafted plan and review | Decide whether to authorize this plan. | Actual approval or requested changes |
| 9. Emitter | planner | Plan slice and applicable authorization | Turn one slice into criteria, constraints, promises and bounded work through the controller. | Goal with controller-assigned identifiers |
| 10. Grantor | person | Goal and approved plan | Decide whether to authorize autonomous execution. | Grant or withheld grant |
| 11. Coordinator | tasker | Durable status, session boundary and next action | Read gdd next and dispatch the named action to the named role; never do a role’s work. | Dispatch and continuation report or handoff |
| 12. Coder | coder | Assigned production action, criteria and governing behaviors | Write tests before changing behavior, then code, and make the tests pass; record production work. | Changes, completed work and producer test claims |
| 13. Controller gates | controller | Exact HEAD, current scope and configured tests | Execute the required tests and checks independently and bind results to that commit. | Controller gate results with provenance, counts, failures or unavailable reasons |
| 14. Reviewer | advisor | Work, criteria, producer claims and gate results at HEAD | Check each criterion has a test that fails without the change, check claims and probe uncovered behavior. | Independent evidence or findings; targeted probes only |
| 15. Behavior recorder | coder | Implemented rules and deciding declarations | Record each established rule in the present tense and anchor it where decided. | Behavior records and anchors |
| 16. Certifier | certifier | Criteria, gate results and independent review evidence | Judge process and evidence provenance; never execute tests or fill missing evidence. | Process followed, Evidence traced, Gaps routed back |
| 17. Router | controller | Certification gaps and findings | Send gate gaps to the controller, code/test repairs to coder, and missed review checks to advisor; retain human-only routing for unknown owners. | Owned findings and next action |
| 18. Closer | controller | Current evidence, promises, behaviors and obligations | Enforce every completion check and account for touched behaviors. | Satisfied goal or named refusal |
| 19. Lander | controller | Satisfied goal or verified release and owned Git state | Name required merge and cleanup steps and refuse completion while they remain; never mutate Git refs or worktrees. | Driver commands, landed record and cleanup report |
| 20. Acceptor | person | Satisfied delivered outcome and complete Before you accept list | Decide whether the outcome meets the intended need. | Voluntary named acceptance or refusal |
| 21. Release grouper | tasker | Goals that can still be driven to completion and delivery scope | Group goals for delivery and record their order through the controller. | Release grouping, without separate release work state |
| 22. Integration verifier | controller | Merged integration HEAD and release members | Execute integration tests and record what they show for the whole release. | Composition evidence at integration HEAD |
| 23. Deployer | coder | Ready release and actual deployment authorization | Ship the authorized release and record where it went. | Deployment evidence |
| 24. Cost keeper | tasker | Provider session records and approved prices | Record measured time and tokens and price known usage; label unknown measures. | Cost sheet with provenance |
| 25. Bug reporter | planner | Observed bug and applicable behaviors | File the defect against the behavior it falsifies; capture a missing descriptive behavior first when needed. | Defect on a behavior, available as a goal root |

## Evidence and authority

Producer test runs are claims. Required passing validation comes from the controller’s own execution at the applicable commit and scope. The reviewer checks those results and makes targeted probes; the certifier traces the evidence and routes gaps instead of running tests. Missing, stale, failed or unavailable evidence remains visible and cannot become a pass through a hand-off. Historical certifications stay unchanged.

This map supplies no new execution authority. Use live commands and honor their refusals. Apply [outcome-preserving control](outcome-preserving-control.md): a routine missing assessment needs correction or independent assessment, while selected consequences reserved for a person retain that stop. Finish and record an admitted action at a due checkpoint, then start no new action without actual continuation. Satisfaction and voluntary acceptance remain separate.

## Data flow

What each step hands to the next. Boxes are actors; cylinders are the records they pass. Each hand-off remains traceable to its inputs; an earlier actor’s report alone cannot prove a result.

```mermaid
flowchart TD
  Need(["Person's need"]) --> Capturer --> Idea[("idea")]
  Idea --> Challenger --> Eval[("evaluation")] --> Refiner --> Idea
  Idea --> Planners["Concept writer, Workflow writer, Specifier"] --> Plan[("plan")]
  Plan --> PlanReviewer["Plan reviewer"] -->|PASS or faults| Plan
  Plan --> Approver["Approver (person)"] -->|approval| Emitter
  Emitter --> Goal[("goal: criteria, constraints, work items")]
  Goal --> Grantor["Grantor (person)"] -->|grant| Coordinator
  Goal --> Coordinator -->|dispatch| Coder
  Coder -->|code, tests, claims| Branch[("goal branch")]
  Branch --> Gates["Controller gates"] --> GateEv[("gate results at commit")]
  GateEv --> Reviewer
  Branch --> Reviewer -->|evidence or findings| GoalEv[("goal evidence")]
  Branch --> Recorder["Behavior recorder"] --> Behaviors[("behaviors")]
  GateEv --> Certifier
  GoalEv --> Certifier -->|report| Router
  Router -->|owned findings| Coder
  Router --> Reviewer
  Router --> Gates
  GoalEv --> Closer --> Satisfied[("satisfied goal")]
  Satisfied --> Lander -->|git commands| Driver["Driver runs git"] --> Clean[("merged, clean repository")]
  Clean --> Acceptor["Acceptor (person)"] --> Accepted[("accepted goal")]
  Accepted --> Grouper["Release grouper"] --> Release[("release")]
  Release --> IntVerifier["Integration verifier"] --> CompEv[("composition evidence")]
  CompEv --> Deployer["Deployer (person authorizes)"] --> Deployed[("deployment evidence")]
  Gates -.spend.-> Cost["Cost keeper"]
  Coder -.spend.-> Cost
  Reviewer -.spend.-> Cost
  Certifier -.spend.-> Cost
  Bug(["Bug found"]) --> Reporter["Bug reporter"] --> Defect[("defect on a behavior")] --> Goal
```

## Implementation boundaries

This is the approved responsibility map for the One-job-simplification stream, not a claim that every route is implemented. Reviewer brief assembly and detailed coder/advisor guidance are the next work item in the reviewer-consumes goal. The certifier-judges goal changes bundled certification instructions and owner routing; until then the bundled script still supplies its existing protocol. The release goal supplies controller-run composition evidence. The clean-repository goal supplies landing and cleanup commands; until available, cleanup remains a driver obligation under live commands and existing authorization. No pending route may be simulated by editing canonical state or treating this document as permission.
