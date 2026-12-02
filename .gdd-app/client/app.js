// Process designer: Rodney Willis
// The shell: a hash router, one fetch per screen, and the pure renderers.
// Each navigation reads fresh controller state. Editors keep a draft until
// the person reviews and confirms it; completed writes reread the controller.
//
// Exported as a factory over `doc` and `fetchImpl` so the routing and race
// behaviour can be tested without a real browser or jsdom — neither of which
// this app may depend on (S1: no dependency outside the distribution).
import { escapeHtml } from "./render.js";
import { auditScreen } from "./audit.js";
import { activityScreen, approvalCard, outcomePanel } from "./write-surface.js";
import { acceptForm, acceptLine, acceptOutcomes, acceptWaitNote, batchResultPanel, confirmPanel, executeBatch, planBatch, prepareBatch, reviewState } from "./accept.js";
import { ideaDetailScreen } from "./idea-detail.js";
import { behaviorDetailScreen, locate } from "./behavior-detail.js";
import { goalDetailScreen, completeReview } from "./goal-detail.js";
import { planDetailScreen } from "./plan-detail.js";
import { defectsScreen, DEFECT_FILTER_KEYS } from "./defects.js";
import { outcomesScreen, emptyOutcomesState, defectTally } from "./outcomes.js";
import { pipelineScreen, threadScreen, emptyPipelineState } from "./pipeline.js";
import { costScreen, emptyCostState, expensive, bucket, PERIODS } from "./cost.js";
import { KEYS, readChoice, readFlag, readRaw, readSet, removeRaw, writeFlag, writeRaw, writeSet } from "./store.js";
import { drawDiagrams, loadFormatting } from "./formatting.js";
import { ALL_WORK, NAV, releaseOptions, selectedOption, topBar } from "./chrome.js";
import { learnMode } from "./help.js";

// governs: B-25a1bb77
export const MODEL_ROLES = ["tasker", "coder", "planner", "advisor", "certifier"];

// Claude documents low, medium, high, xhigh, and max. Codex documents none,
// minimal, low, medium, high, and xhigh. Grok documents low, medium, high,
// and xhigh. The dropdown and models set share this list. A stored value
// outside it stays selectable so the form does not drop it.
// governs: B-25a1bb77
export const MODEL_REASONING_LEVELS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];

// A built-in provider whose CLI takes fewer levels: `agy --effort` takes low,
// medium, high, xhigh and max only. The controller's models set states the
// same closed set and refuses the rest.
// governs: B-25a1bb77
export const PROVIDER_REASONING_LEVELS = { gemini: ["low", "medium", "high", "xhigh", "max"] };

// governs: B-25a1bb77
export function reasoningLevelsFor(provider) {
  return Object.hasOwn(PROVIDER_REASONING_LEVELS, provider) ? PROVIDER_REASONING_LEVELS[provider] : MODEL_REASONING_LEVELS;
}

// Hosted providers plus local. The dropdown and models set share this list.
// governs: B-25a1bb77
export const MODEL_PROVIDERS = ["codex", "claude", "grok", "gemini", "copilot", "local"];

// governs: B-25a1bb77
export const LOCAL_FORMATS = ["openai", "anthropic"];

// governs: B-25a1bb77
const CLOSED_FIELDS = {
  provider: MODEL_PROVIDERS,
  format: LOCAL_FORMATS,
  reasoning: MODEL_REASONING_LEVELS,
};

// governs: B-9ffa5590
export function modelDraft(models) {
  const roles = Object.fromEntries(MODEL_ROLES.map(role => [role, models.roles[role].map(rung => ({ ...rung }))]));
  return {
    roles,
    // The same objects `roles` holds. A field edit mutates one; an undone
    // add or move puts those objects back in this order. Rotation follows
    // that list at save time.
    original: Object.fromEntries(MODEL_ROLES.map(role => [role, roles[role].slice()])),
    rotate: models.rotate || {},
    name: "",
  };
}

// A closed field is a select of every preset. A datalist hides every option
// that does not match the value already in the box.
// governs: B-25a1bb77
function closedSelect(role, index, key, value, levels, allowBlank) {
  const current = String(value ?? "");
  const listed = current !== "" && !levels.includes(current) ? [current, ...levels] : levels;
  const options = [];
  if (allowBlank || current === "") options.push(`<option value=""${current === "" ? " selected" : ""}></option>`);
  for (const level of listed) options.push(`<option value="${escapeHtml(level)}"${level === current ? " selected" : ""}>${escapeHtml(level)}</option>`);
  const id = `model-${role}-${index}-${key}`;
  return `<label>${escapeHtml(key)} <select id="${id}" data-model-role="${role}" data-index="${index}" data-field="${key}">${options.join("")}</select></label>`;
}

// A closed reasoning set has no blank choice: models set needs a level.
// governs: B-25a1bb77
function modelField(role, index, key, value = "", provider = "") {
  if (key === "reasoning" && Object.hasOwn(PROVIDER_REASONING_LEVELS, provider)) return closedSelect(role, index, key, value, PROVIDER_REASONING_LEVELS[provider], false);
  if (CLOSED_FIELDS[key]) return closedSelect(role, index, key, value, CLOSED_FIELDS[key], key === "reasoning");
  const id = `model-${role}-${index}-${key}`;
  return `<label>${escapeHtml(key)} <input id="${id}" data-model-role="${role}" data-index="${index}" data-field="${key}" value="${escapeHtml(value)}"></label>`;
}

// governs: B-25a1bb77
export function modelsSettingsScreen(data, draft = data.models && modelDraft(data.models)) {
  if (!data.ok || !draft) return `<h1>Settings</h1><h2>Models</h2>${outcomePanel(data)}`;
  const sections = MODEL_ROLES.map(role => `<section class="card"><h3>${role}</h3>
    ${draft.rotate[role] ? `<p>Current rotation: ${escapeHtml(draft.rotate[role].join(", "))}</p>` : ""}
    ${draft.roles[role].map((rung, index) => `<fieldset><legend>Rung ${index + 1}</legend>
      ${modelField(role, index, "provider", rung.provider)}
      ${modelField(role, index, "model", rung.model)}
      ${modelField(role, index, "reasoning", rung.reasoning, rung.provider)}
      ${rung.provider === "local" ? modelField(role, index, "format", rung.format) + modelField(role, index, "endpoint", rung.endpoint) + modelField(role, index, "api_key_env", rung.api_key_env) : ""}
      <p class="actions">${["up", "down", "remove"].map(action => `<button type="button" data-model-action="${action}" data-role="${role}" data-index="${index}" ${action === "up" && index === 0 || action === "down" && index === draft.roles[role].length - 1 ? "disabled" : ""} aria-label="${action} ${role} rung ${index + 1}">${action}</button>`).join("")}</p>
    </fieldset>`).join("")}
    <button type="button" data-model-action="add" data-role="${role}">Add ${role} rung</button></section>`).join("");
  return `<h1>Settings</h1><h2>Models</h2><p>Edit the ladder in order, primary first. Local endpoints are not checked here. api_key_env names an environment variable; enter no key.</p>
    ${sections}<label>Your name <input id="models-approver" autocomplete="name" value="${escapeHtml(draft.name)}"></label>
    <p class="actions"><button type="button" data-model-action="save" class="primary">Review save for every role</button></p><div id="models-message" role="status"></div>`;
}

// governs: B-25a1bb77, B-9ffa5590
export function editModelDraft(draft, role, action, index) {
  if (!MODEL_ROLES.includes(role)) return false;
  const rungs = draft.roles[role];
  if (action === "add") rungs.push({ provider: "claude", model: "", reasoning: "low" });
  else if (!Number.isInteger(index) || !rungs[index]) return false;
  else if (action === "remove") rungs.splice(index, 1);
  else if (action === "up" && index > 0) [rungs[index - 1], rungs[index]] = [rungs[index], rungs[index - 1]];
  else if (action === "down" && index < rungs.length - 1) [rungs[index + 1], rungs[index]] = [rungs[index], rungs[index + 1]];
  else return false;
  return true;
}

// A rung is one space-separated string. A field value that itself contains
// whitespace becomes another token, so `model=test reasoning=high` stores a
// reasoning key the person left blank. Refuse that before it is serialized.
// governs: B-5784e0d5
function rungToken(value) {
  const text = String(value ?? "").trim();
  if (/\s/.test(text)) return null;
  return text;
}

// governs: B-9ffa5590, B-5784e0d5, B-25a1bb77
export function modelFlags(draft, role) {
  const rung = [];
  for (const item of draft.roles[role]) {
    if (item.provider === "local") {
      const model = rungToken(item.model);
      const format = rungToken(item.format || "");
      const endpoint = rungToken(item.endpoint || "");
      const reasoning = rungToken(item.reasoning || "");
      const apiKeyEnv = rungToken(item.api_key_env || "");
      if ([model, format, endpoint, reasoning, apiKeyEnv].includes(null)) {
        return { ok: false, code: "invalid_value", role, message: "A rung field cannot contain whitespace." };
      }
      let text = `local model=${model} format=${format} endpoint=${endpoint}`;
      if (reasoning) text += ` reasoning=${reasoning}`;
      if (apiKeyEnv) text += ` api_key_env=${apiKeyEnv}`;
      rung.push(text);
    } else {
      const provider = rungToken(item.provider);
      const model = rungToken(item.model);
      const reasoning = rungToken(item.reasoning || "");
      if ([provider, model, reasoning].includes(null)) {
        return { ok: false, code: "invalid_value", role, message: "A rung field cannot contain whitespace." };
      }
      const closed = PROVIDER_REASONING_LEVELS[provider];
      if (Object.hasOwn(PROVIDER_REASONING_LEVELS, provider) && !closed.includes(reasoning)) {
        return { ok: false, code: "invalid_value", role, message: `A ${provider} rung's reasoning must be one of ${closed.join(", ")}.` };
      }
      rung.push(`${provider} ${model} ${reasoning}`);
    }
  }
  const original = draft.original[role];
  const current = draft.roles[role];
  const sameList = original.length === current.length && original.every((rung, index) => rung === current[index]);
  const rotate = sameList ? draft.rotate[role]?.map(String) : rung.map((_, index) => String(index));
  return { role, rung, ...(rotate ? { rotate } : {}) };
}

// governs: B-3424c468, B-5784e0d5
export async function prepareModelSave(post, draft) {
  const name = draft.name.trim();
  if (!name) return { ok: false, code: "approval_required", message: "A name is required." };
  if (/[\x00-\x1f\x7f]/.test(draft.name)) return { ok: false, code: "invalid_approver", message: "The name must be a single line without control characters." };
  const batch = { ok: true, prepared: [], results: [] };
  for (const role of MODEL_ROLES) {
    if (!draft.roles[role].length) {
      batch.results.push({ role, ok: false, code: "missing_argument", message: "At least one rung is required; this role will stay unchanged." });
      continue;
    }
    try {
      const flags = modelFlags(draft, role);
      if (flags.ok === false) {
        batch.results.push({ role, ok: false, code: flags.code, message: flags.message });
        continue;
      }
      const held = await post("/api/invoke", { command: "models set", flags });
      if (!held.ok || !held.card) { batch.results.push({ ...held, role }); continue; }
      const named = await post("/api/approvals/approve", { card: held.card.id, approved_by: name });
      if (named.ok && named.card) batch.prepared.push({ role, card: named.card });
      else {
        await post("/api/approvals/discard", { card: held.card.id });
        batch.results.push({ ...named, role });
      }
    } catch (error) {
      batch.results.push({ role, ok: false, code: "request_failed", message: String(error.message || error) });
    }
  }
  return batch;
}

// governs: B-3424c468
export async function executeModelSave(post, batch) {
  const results = [...batch.results];
  for (const { role, card } of batch.prepared) {
    try { results.push({ ...await post("/api/approvals/run", { card: card.id }), role }); }
    catch (error) { results.push({ role, ok: false, code: "outcome_unknown", message: String(error.message || error) }); }
  }
  return results;
}

// governs: B-3424c468
export function modelConfirmMarkup(draft, prepared) {
  return prepared.map(row => {
    const lines = (draft.roles[row.role] || []).map((rung, index) => {
      const keys = ["provider", "model", "reasoning", ...(rung.provider === "local" ? ["format", "endpoint", "api_key_env"] : [])];
      const text = keys.filter(key => String(rung[key] ?? "").trim() !== "").map(key => `${key} ${rung[key]}`).join(", ");
      return `<p>Rung ${index + 1}: ${escapeHtml(text)}</p>`;
    }).join("");
    return `<h3>${escapeHtml(row.role)}</h3>${lines}`;
  }).join("");
}

// governs: B-3424c468
function modelResults(results) {
  return `<ul>${results.map(row => `<li><strong>${escapeHtml(row.role)}</strong>: ${row.ok ? "Saved" : `${escapeHtml(row.code || "refused")} — ${escapeHtml(row.message || "No answer")}`}</li>`).join("")}</ul>`;
}

// governs: B-b1e43888, B-25a1bb77
export function makeRoutes(defectFilterRef = { current: "open" }, outcomesRef = { current: emptyOutcomesState() }, pipelineRef = { current: emptyPipelineState() }, costRef = { current: emptyCostState() }) {
  return [
    // Journey 1, the home screen. One row per thread, built in the browser
    // from `goals` plus the `ideas`, `plans` and `releases` companions —
    // three sub-second reads rather than the eighteen-second `dashboard`,
    // which also walks work items this screen never draws.
    { path: "pipeline", label: "Pipeline", command: "goals", render: (data) => pipelineScreen(data, pipelineRef.current), scoped: true },
    // Journey 5. `outcomes` is the whole first paint; `areas` arrives beside
    // it for the rail's descriptions, and an `outcome show` per opened row.
    { path: "outcomes", label: "Outcomes", command: "outcomes", render: (data) => outcomesScreen(data, outcomesRef.current), scoped: false },
    // Journey 4. One read — `bugs` — with the behaviors catalog fetched
    // beside it, because `bugs` names the behavior a defect falsifies and
    // the catalog is what files that behavior under an outcome.
    // Journey 5's other half. One portfolio read — `cost --all`, or
    // `cost --release R` when a release is picked — with the goal titles the
    // cost rows do not carry, and a per-goal read per table row for roles.
    { path: "cost", label: "Cost", command: "cost", render: (data) => costScreen({ cost: data, goalList: data.goalList }, costRef.current, pipelineRef.current.release), scoped: false },
    { path: "defects", label: "Defects", command: "bugs", render: (data) => defectsScreen(data, defectFilterRef.current), scoped: false },
    { path: "audit", label: "Audit", command: "audit", render: auditScreen, scoped: false },
    { path: "settings", label: "Settings", command: "models show", render: modelsSettingsScreen, scoped: false },
    { path: "activity", label: "Activity", command: "activity", render: activityScreen, scoped: false },
  ];
}

// A detail screen reached only by clicking through from a list — not a top
// nav destination, so it lives outside `routes` rather than as one more
// entry `chrome()` would render a nav link for.
// governs: B-bf743fc8, B-c78fd044
export const DETAIL_ROUTES = {
  idea: { command: "ideas", paramName: "idea", render: ideaDetailScreen, formatted: true },
  behavior: { command: "behaviors", paramName: "behavior", render: behaviorDetailScreen },
  goal: { command: "status", paramName: "goal", render: goalDetailScreen, formatted: true },
  plan: { command: "plans", paramName: "plan", render: planDetailScreen, formatted: true },
  // One thread's whole lineage. The key is the thread's root, not a
  // controller identifier, so it carries no param: the screen joins the same
  // reads the Pipeline does and finds the thread in them.
  thread: { command: "goals", render: null },
};

// governs: B-c78fd044, B-ebc4596e, B-8ce7683f
function routeForHash(hash, routes) {
  // The whole tail is the identity; plan paths include slashes.
  const [path, ...rest] = hash.replace(/^#\//, "").split("/");
  let id = rest.join("/");
  const detail = Object.hasOwn(DETAIL_ROUTES, path) ? DETAIL_ROUTES[path] : null;
  if (path === "plan") {
    try {
      id = decodeURIComponent(id);
      if (!id || id.includes("\0")) throw new URIError("Missing or invalid plan path");
    } catch (error) {
      if (!(error instanceof URIError)) throw error;
      return { path, render: detail.render, scoped: false,
        refusal: { ok: false, code: "invalid_route_encoding", message: `Cannot open this plan link: ${error.message}` } };
    }
  }
  if (path === "thread" && id) {
    let key = id;
    try {
      key = decodeURIComponent(id);
    } catch (error) {
      if (!(error instanceof URIError)) throw error;
      return { path, render: (data) => threadScreen(data, id), scoped: false,
        refusal: { ok: false, code: "invalid_route_encoding", message: `Cannot open this thread link: ${error.message}` } };
    }
    return { path, label: "Thread", command: "goals", scoped: true, render: (data) => threadScreen(data, key) };
  }
  if (detail && id) return {
    path, label: path, command: detail.command, render: detail.render, scoped: false, formatted: Boolean(detail.formatted),
    paramName: detail.paramName, paramValue: id,
  };
  return routes.find((item) => item.path === (path || "pipeline")) || routes[0];
}

// governs: B-22f30c40, B-e87fd2b0, B-f40227be, B-bf743fc8, B-1a29c758, B-c78fd044, B-b1e43888, B-c2b3d9d0, B-f3916cf2, B-7e60205e, B-ba2a2b4f, B-3bec4bbf
export function createApp({
  doc = document, fetchImpl = fetch, loadFormattingImpl = loadFormatting, drawDiagramsImpl = drawDiagrams,
} = {}) {
  // W7: one scope control across every screen it applies to, not one per
  // screen. It drives the server-side ?history param on the `goals` read the
  // Pipeline and Thread screens are built from: the only client-side
  // reduction the app still has.
  const scopeRef = { current: { scope: "in-flight" } };
  // Which defects the Defects screen shows. Remembered per browser, like the
  // other view preferences: a value stored by an older version of this app,
  // or no storage at all, reads as `open`.
  // governs: B-9bdd9705, B-ba2a2b4f
  const defectFilterRef = { current: readChoice(KEYS.defectFilter, DEFECT_FILTER_KEYS, "open") };
  // governs: B-279b6e2a
  const outcomesRef = { current: emptyOutcomesState(readRaw(KEYS.outcomesArea)) };
  // Which <main> elements already carry the Outcomes click handler.
  // renderMain replaces the element's contents, not the element, so wiring
  // per render would stack handlers and a toggle would fire once per repaint.
  const outcomesWired = new WeakSet();
  const pipelineRef = { current: emptyPipelineState({
    release: readRaw(KEYS.release) || null,
    needsCollapsed: readFlag(KEYS.needsCollapsed),
    showFinished: readFlag(KEYS.showFinished),
    collapsed: [...readSet(KEYS.threadsCollapsed)],
  }) };
  // governs: B-0df28351
  const costRef = { current: emptyCostState({ period: readChoice(KEYS.costPeriod, PERIODS.map((p) => p.key), "month") }) };
  // What the top bar shows, filled from whatever read lands. `releases` stays
  // null until something has actually asked, so the filter can tell "not
  // asked yet" from "asked and refused".
  const barRef = { current: { releases: null, checkpoint: null, activeGoals: 0, runningGoal: null, readAt: null } };
  const learn = learnMode(doc);
  const routes = makeRoutes(defectFilterRef, outcomesRef, pipelineRef, costRef);

  // A generation token. `loadRoute` is async; a slower earlier fetch must not
  // overwrite a faster later one just because it resolves last — an
  // adversarial review of an earlier version found exactly this, switching
  // screens quickly and having the wrong screen's data render.
  let generation = 0;
  let settledGeneration = 0;
  let currentRoute = null;
  let currentData = null;
  let settingsDraft = null;
  let settingsBusy = false;
  // The status each goal had in the most recent read that carried it, from
  // the list or a detail screen. Accept judges eligibility against this, so
  // navigating to a screen that reads no goals does not wind it back to the
  // snapshot the form was opened with.
  // governs: B-d12c8443
  const lastSeen = new Map();
  // Cached descriptions are passed to renderers, which decide reference presentation.
  const referenceLabels = Object.create(null);

  /**
   * Every read that carries a goal's status updates what eligibility is
   * judged against: a goals listing, a goal's status for its detail screen,
   * and the status reads the batch-accept form makes for each goal's
   * outcomes. A read that bypassed this left a goal read as no longer
   * satisfied still sent for acceptance.
   */
  // governs: B-d12c8443, B-31c84012
  function rememberStatuses(data) {
    if (!data || data.ok === false) return;
    for (const row of [...(Array.isArray(data.goals) ? data.goals : []), ...(Array.isArray(data.ideas) ? data.ideas : []), ...(Array.isArray(data.plans) ? data.plans : [])]) {
      const id = row.id || row.idea_id || row.plan;
      if (id && row.title) referenceLabels[id] = { title: row.title };
    }
    if (data.goal_id && data.title) referenceLabels[data.goal_id] = { title: data.title };
    if (data.goal_id) for (const row of [...(data.work || []), ...(data.criteria || []), ...(data.constraints || []), ...(data.findings || []), ...(data.pending_decisions || [])]) {
      referenceLabels[data.goal_id + "/" + row.id] = { title: row.title || row.statement || row.summary || row.question };
    }
    for (const goal of Array.isArray(data.goals) ? data.goals : []) lastSeen.set(goal.id, { id: goal.id, title: goal.title, status: goal.status });
    if (data.goal_id && data.status) lastSeen.set(data.goal_id, { id: data.goal_id, title: data.title, status: data.status });
  }

  async function read(command, scoped, param) {
    const params = new URLSearchParams();
    if (scoped && scopeRef.current.scope === "all") params.set("history", "");
    if (command === "audit") params.set("all", "");
    // The Cost screen's scope. The period toggle picks between the whole
    // portfolio and one release, and those are two different reads, not two
    // views of one — so the toggle re-reads when it crosses that line.
    // governs: B-0df28351
    if (command === "cost" && !param) {
      const release = pipelineRef.current.release;
      if (costRef.current.period === "release" && release) params.set("release", release);
      else params.set("all", "");
    }
    // The catalog screen renders `groups`, which the controller returns only
    // with --full; without it the screen was blank over 287 records.
    // governs: B-3fe35cfe
    if (command === "behaviors" && !param) params.set("full", "");
    // The goal screen renders criteria, constraints, work, findings and
    // pending decisions, which the controller returns only with --full; the
    // counts it answers by default name no row. The accept review reads
    // `status` too and only wants `before_you_accept`, which --full still
    // carries, so one rule covers both reads.
    // governs: B-67003c84
    if (command === "status") params.set("full", "");
    if (param) params.set(param.name, param.value);
    const query = params.toString();
    const response = await fetchImpl(`/api/${encodeURIComponent(command)}${query ? `?${query}` : ""}`);
    return response.json();
  }

  /**
   * The reads a screen needs beside its own. The Goal screen's cost and
   * behavior tabs are `cost --goal G` and `behaviors --goal G --full`, which
   * are two more admitted reads rather than two more fields on `status`; they
   * are fetched alongside it and merged under their own keys, so a tab that
   * could not be read says so and the rest of the screen still renders.
   */
  // governs: B-76a22449, B-84361de4
  async function companionReads(route) {
    if (route.refusal) return {};
    const one = async (path, key) => {
      try {
        const response = await fetchImpl(path);
        return { [key]: await response.json() };
      } catch (error) {
        return { [key]: { ok: false, code: "read_failed", message: String((error && error.message) || error) } };
      }
    };
    if (route.path === "defects") {
      return one("/api/behaviors?full=", "catalog");
    }
    // The rail's area descriptions. The grouped `outcomes` read carries each
    // area's name and status but not its description, and `areas` is
    // sub-second, so it is paid for at first paint rather than lazily.
    if (route.path === "outcomes") {
      return one("/api/areas", "areaList");
    }
    // The branch map's joins. Each of these is sub-second; together they
    // carry the lineage `dashboard` spends eighteen seconds producing.
    // The titles. `cost` rows carry a goal id and no title, and `goals`
    // with history is sub-second, so the table names each goal rather than
    // showing an identifier alone.
    if (route.path === "cost") {
      return one("/api/goals?history=", "goalList");
    }
    if (route.path === "pipeline" || route.path === "thread") {
      const history = scopeRef.current.scope === "all" ? "history=" : "";
      const parts = await Promise.all([
        one(`/api/ideas?${history}`, "ideaList"),
        one(`/api/plans?${history}`, "planList"),
        one("/api/releases", "releaseList"),
      ]);
      return Object.assign({}, ...parts);
    }
    if (route.path !== "goal" || !route.paramValue) return {};
    const id = encodeURIComponent(route.paramValue);
    const parts = await Promise.all([
      one(`/api/cost?goal=${id}`, "cost"),
      one(`/api/behaviors?goal=${id}&full=`, "catalog"),
    ]);
    return Object.assign({}, ...parts);
  }

  // The route table still has more entries than the prototype has
  // destinations. Taking those entries off the page would not make them
  // secondary, it would make Audit, Settings and Activity unreachable, so
  // they go in a second group after the bar's four.
  // governs: B-c78fd044
  const SECONDARY = routes.filter((item) => !NAV.some((entry) => entry.path === item.path));

  function secondaryLinks(active) {
    const links = SECONDARY.map((item) => `<a href="#/${item.path}" class="nav minor ${item.path === active ? "current" : ""}">${escapeHtml(item.label)}</a>`).join("");
    return `<nav class="secondary" data-help="nav">${links}</nav>`;
  }

  /**
   * The top bar renders before the read it describes comes back, so it is
   * drawn twice: once with nothing known — "Not read yet", no session — and
   * again from the committed read. Nothing here invents a value the controller
   * did not state: with no checkpoint in the read the chip says no session is
   * running rather than drawing a clock over nothing.
   */
  function chrome(active) {
    const bar = barRef.current;
    const scopeControl = `<label class="scope" data-help="scope">
      <input type="checkbox" id="scope-all" ${scopeRef.current.scope === "all" ? "checked" : ""}>
      all, with history
    </label>`;
    const theme = `<button type="button" id="theme-toggle" class="theme-toggle" aria-label="Switch to ${isDark() ? "light" : "dark"} mode">${isDark() ? "Light" : "Dark"}</button>`;
    return topBar({
      active,
      releases: bar.releases,
      selectedRelease: pipelineRef.current.release || ALL_WORK,
      checkpoint: bar.checkpoint,
      activeGoals: bar.activeGoals,
      runningGoal: bar.runningGoal,
      readAt: bar.readAt,
      now: Date.now(),
      learnOn: learn.on,
      extra: secondaryLinks(active) + scopeControl + theme,
    });
  }

  /**
   * Reconcile the remembered release filter against what the controller
   * actually offers. `topBar` falls back visually via `selectedOption`, so
   * keeping a stale id on `pipelineRef` leaves Pipeline dimming every thread
   * while the selector reads "All work".
   */
  // governs: B-3bec4bbf
  function reconcileRelease(releases) {
    const current = pipelineRef.current.release;
    if (!current) return false;
    if (selectedOption(releaseOptions(releases), current).id === current) return false;
    pipelineRef.current.release = null;
    removeRaw(KEYS.release);
    if (costRef.current.period === "release") {
      costRef.current.period = "month";
      writeRaw(KEYS.costPeriod, "month");
    }
    return true;
  }

  /**
   * What the bar knows, updated from whatever the committed read happens to
   * carry. A read that says nothing about releases, the session or the goals
   * leaves the previous answer standing rather than replacing it with a
   * fabricated empty one.
   */
  function updateBar(data, readAt) {
    const bar = barRef.current;
    bar.readAt = readAt;
    if (data && Object.hasOwn(data, "releaseList")) {
      bar.releases = data.releaseList;
      reconcileRelease(data.releaseList);
    }
    bar.checkpoint = data && typeof data.checkpoint === "object" && data.checkpoint !== null ? data.checkpoint : null;
    if (data && data.ok !== false && Array.isArray(data.goals)) {
      const running = data.goals.filter((goal) => goal.status === "active");
      bar.activeGoals = running.length;
      bar.runningGoal = running.length ? running[0].id : null;
    }
  }

  // The release filter is on every screen, and only the Pipeline screen's own
  // read fetches `releases`. One read per page load fills the filter
  // everywhere else; a refusal narrows the filter to "All work" rather than
  // taking the bar down, which is `releaseOptions`' own behaviour.
  // governs: B-3bec4bbf, B-1a29c758
  async function fillReleases() {
    if (barRef.current.releases !== null) return;
    const pending = { ok: false, code: "read_in_flight", message: "reading releases" };
    barRef.current.releases = pending;
    let next;
    try {
      const response = await fetchImpl("/api/releases");
      next = await response.json();
    } catch (error) {
      next = { ok: false, code: "read_failed", message: String((error && error.message) || error) };
    }
    if (barRef.current.releases !== pending) return;
    barRef.current.releases = next;
    const wasCostRelease = costRef.current.period === "release";
    const cleared = reconcileRelease(barRef.current.releases);
    if (!currentRoute || settledGeneration !== generation) return;
    paintHeader(currentRoute);
    if (cleared) {
      if (currentRoute.path === "cost" && wasCostRelease) {
        costRef.current.roles = new Map();
        costRef.current.rolesStatus = "idle";
        loadRoute(currentRoute);
      } else if (currentRoute.path === "cost" || currentRoute.path === "pipeline") {
        renderMain();
      }
    }
  }

  function paintHeader(route) {
    const header = doc.getElementById("header");
    if (!header) return;
    header.innerHTML = `<header>${chrome(route.path)}</header>`;
    wireHeader(route);
  }

  /** Re-render only `<main>` from the last committed data, without touching
   *  the header — a full header rebuild on every keystroke would drop focus
   *  out of the search box that triggered it. */
  // governs: B-25a1bb77
  function renderMain() {
    if (!currentRoute || !currentData) return;
    doc.querySelector("main").innerHTML = currentRoute.path === "settings" ? modelsSettingsScreen(currentData, settingsDraft) : currentRoute.render({ ...currentData, references: { ...referenceLabels, ...currentData.references } });
    if (currentRoute.formatted) drawMainDiagrams();
  }

  // Mermaid measures real elements, so diagrams draw after the screen's HTML
  // is in <main>, and again from their kept source when the theme changes.
  function drawMainDiagrams() {
    const main = doc.querySelector("main");
    if (!main) return;
    drawDiagramsImpl(main, { dark: isDark(), doc }).catch((error) => {
      globalThis.console.error(`gdd-app: drawing diagrams failed: ${error.message}`);
    });
  }

  // <main> itself is never replaced -- only its innerHTML is (renderMain)
  // -- so its listeners are attached exactly once, by loadRoute. #header's
  // own children are rebuilt whenever the header's innerHTML is rewritten,
  // and get fresh listeners from wireHeader each time.
  //
  // Dark or light: the saved choice (data-theme, set before first paint by
  // index.html), else the OS setting. A per-viewer convenience kept in
  // localStorage; the page works the same without it.
  function isDark() {
    const root = doc.documentElement;
    const chosen = root && root.dataset ? root.dataset.theme : null;
    if (chosen) return chosen === "dark";
    const view = doc.defaultView;
    return Boolean(view && view.matchMedia && view.matchMedia("(prefers-color-scheme: dark)").matches);
  }

  function wireHeader(route) {
    const themeButton = doc.getElementById("theme-toggle");
    if (themeButton && doc.documentElement) {
      themeButton.addEventListener("click", () => {
        const next = isDark() ? "light" : "dark";
        doc.documentElement.dataset.theme = next;
        try { doc.defaultView.localStorage.setItem("gdd-theme", next); } catch { /* storage blocked: the choice lasts this page */ }
        themeButton.textContent = next === "dark" ? "Light" : "Dark";
        themeButton.setAttribute("aria-label", `Switch to ${next === "dark" ? "light" : "dark"} mode`);
        if (currentRoute && currentRoute.formatted) drawMainDiagrams();
      });
    }
    const learnButton = doc.getElementById("learn-toggle");
    if (learnButton) {
      learnButton.addEventListener("click", () => {
        learn.toggle();
        learnButton.classList.toggle("current", learn.on);
        learnButton.setAttribute("aria-pressed", String(learn.on));
      });
    }
    // Scoping to a release is a per-viewer preference, kept across page loads
    // and re-read for the screen that actually scopes by it.
    const releaseSelect = doc.getElementById("release-filter");
    if (releaseSelect) {
      releaseSelect.addEventListener("change", (event) => {
        const chosen = event.target.value || null;
        if (chosen === pipelineRef.current.release) return;
        pipelineRef.current.release = chosen;
        if (chosen === null) {
          removeRaw(KEYS.release);
          if (costRef.current.period === "release") {
            costRef.current.period = "month";
            writeRaw(KEYS.costPeriod, "month");
          }
        } else {
          writeRaw(KEYS.release, chosen);
        }
        loadRoute(route);
      });
    }
    doc.getElementById("scope-all").addEventListener("change", (event) => {
      scopeRef.current = { scope: event.target.checked ? "all" : "in-flight" };
      // Scope changes what a scoped route fetched from the controller; an
      // unscoped screen already holds everything and only re-renders.
      if (route.scoped) loadRoute(route);
      else if (settledGeneration === generation) renderMain();
    });
  }

  // --- the write path ------------------------------------------------------
  //
  // Nothing here decides whether a command may run. The server issues a card,
  // consumes it, and answers; this posts ids forward and renders what comes
  // back. Every step is a separate request, so a state change is never a
  // side effect of loading a screen.

  // The card or outcome currently on screen, over the top of whatever route
  // is loaded. Held here rather than in the route so acknowledging it returns
  // to exactly the screen the operator was on.
  let overlay = null;

  async function post(path, body) {
    const response = await fetchImpl(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return response.json();
  }

  // governs: B-3424c468
  function renderOverlay() {
    const host = doc.getElementById("overlay");
    if (!host) return;
    if (!overlay) {
      host.innerHTML = "";
      for (const pressed of doc.querySelectorAll?.(".pressed") || []) pressed.classList?.remove?.("pressed");
      return;
    }
    host.innerHTML = overlay.kind === "models-confirm"
      ? `<section class="card" aria-labelledby="models-confirm-title"><h2 id="models-confirm-title" tabindex="-1">Confirm model ladder save</h2><p>Nothing has run yet. A refusal on one role does not stop the others.</p>${modelConfirmMarkup(settingsDraft || { roles: {} }, overlay.batch.prepared)}${modelResults(overlay.batch.results)}<button id="models-run" type="button">Save every role</button><button id="models-discard" type="button">Discard</button></section>`
      : overlay.kind === "models-result" ? `<section class="outcome" role="status"><h2>Model ladder save results</h2>${modelResults(overlay.results)}<button id="models-ack" type="button">Acknowledge</button></section>`
      : overlay.kind === "card"
      ? approvalCard(overlay.card, { awaitingConfirmation: overlay.awaitingConfirmation, references: referenceLabels })
      : overlay.kind === "accept-form"
        ? acceptForm(overlay)
        : overlay.kind === "accept-confirm"
          ? confirmPanel(overlay.batch)
          : overlay.kind === "batch-result"
          ? batchResultPanel(overlay.result)
          : outcomePanel(overlay.outcome);
    wireOverlay();
    if (overlay.kind === "models-confirm") host.querySelector?.("#models-confirm-title")?.focus?.();
    // The overlay sits above main, so a control clicked at the foot of a long
    // screen opens a panel the person cannot see. Bring it into view and put
    // the cursor where the next keystroke belongs.
    host.scrollIntoView?.({ block: "start" });
    if (overlay.kind === "accept-form") host.querySelector?.("#accept-approver")?.focus?.({ preventScroll: true });
  }

  function showCard(answer, awaitingConfirmation = false) {
    // A refusal at hold time — a command on no list, a bad argument — is an
    // outcome like any other rather than a card nobody can act on.
    if (!answer.ok || !answer.card) {
      overlay = { kind: "outcome", outcome: answer };
    } else {
      overlay = { kind: "card", card: answer.card, awaitingConfirmation };
    }
    renderOverlay();
  }

  // governs: B-3424c468
  function wireOverlay() {
    const approve = doc.getElementById("card-approve");
    if (approve) {
      approve.addEventListener("click", async () => {
        const field = doc.getElementById("card-approver");
        const name = field ? field.value : "";
        // Naming a person does not run anything: it returns a card carrying
        // the finished argv, which the operator then confirms.
        const answer = await post("/api/approvals/approve", { card: approve.dataset.card, approved_by: name });
        if (!answer.ok && answer.code === "approval_required") {
          // The card survives a blank name, so the operator can simply type
          // one. Re-render the same card with the refusal alongside it.
          const host = doc.getElementById("overlay");
          if (host) host.insertAdjacentHTML("beforeend", `<p class="refusal-code">${escapeHtml(answer.message || "a name is required")}</p>`);
          return;
        }
        showCard(answer, true);
      });
    }

    const run = doc.getElementById("card-run");
    if (run) {
      run.addEventListener("click", async () => {
        const card = overlay && overlay.card;
        const endpoint = card && card.tier === "T1" ? "/api/approvals/confirm" : "/api/approvals/run";
        const outcome = await post(endpoint, { card: run.dataset.card });
        overlay = { kind: "outcome", outcome };
        renderOverlay();
      });
    }

    const discard = doc.getElementById("card-discard");
    if (discard) {
      discard.addEventListener("click", async () => {
        await post("/api/approvals/discard", { card: discard.dataset.card });
        overlay = null;
        renderOverlay();
      });
    }

    wireAcceptOverlay();
    wireModelOverlay();

    const ack = doc.getElementById("outcome-ack");
    if (ack) {
      ack.addEventListener("click", () => {
        overlay = null;
        renderOverlay();
        // The workspace has moved: re-read rather than leaving the screen
        // showing what it said before the command ran. `currentRoute` carries
        // its own paramValue, so a detail screen reloads as itself.
        if (currentRoute) loadRoute(currentRoute);
      });
    }
  }

  // --- accepting satisfied goals ------------------------------------------
  //
  // One name for the batch, remembered for the page's life so the next form
  // shows it. The batch itself is accept.js's; this only opens the form, runs
  // it on submit, and keeps the result on screen across the re-read.
  let rememberedName = "";

  /**
   * The goals as last read: the list's own rows, or the detail's one goal
   * from its latest status read. Falls back to what the form was opened with
   * only when the screen has read nothing newer for those rows.
   */
  // governs: B-d12c8443, B-67003c84
  function latestGoals(form) {
    const opened = new Map((form.goals || []).map((goal) => [goal.id, goal]));
    // The digest the detail screen displayed travels with its goal whatever
    // was read since: it is what the person was shown.
    return form.goalIds
      .map((id) => (lastSeen.get(id) ? { ...lastSeen.get(id), ...(opened.get(id)?.reviewed ? { reviewed: opened.get(id).reviewed } : {}) } : opened.get(id)))
      .filter(Boolean);
  }

  // governs: B-d12c8443, B-31c84012
  function openAcceptForm(goals, goalIds, from) {
    if (!goalIds.length) return;
    const form = { kind: "accept-form", goals: goals.map(goal => ({ ...goal })), goalIds, from, name: rememberedName, outcomes: {} };
    // The screen this form opened from has already read the goal's status, and
    // that read is the review the person was shown. Reusing it opens
    // authorization at once instead of waiting out a second identical read,
    // which against a real workspace takes tens of seconds.
    if (currentData && goalIds.includes(currentData.goal_id) && completeReview(currentData, currentData.goal_id)) {
      form.outcomes[currentData.goal_id] = currentData;
    }
    overlay = form;
    renderOverlay();
    // Each eligible goal's outcomes come from its own status read, filled in
    // as they land without re-rendering the form, so a name being typed stays.
    const { eligible } = planBatch(goals, goalIds);
    for (const id of eligible) if (!form.outcomes[id]) loadAcceptReview(form, id, eligible);
  }

  /**
   * Authorization is closed while any eligible row's controller review is
   * outstanding, and says so, so a click cannot land on a form that would only
   * refuse it. A read that came back incomplete can be run again from here.
   */
  // governs: B-5dfcd159
  function paintAcceptReadiness(form) {
    if (overlay !== form) return;
    const eligible = planBatch(latestGoals(form), form.goalIds).eligible;
    const state = reviewState(eligible, form.outcomes);
    const submit = doc.getElementById("accept-submit");
    if (submit) submit.disabled = !state.ready;
    const wait = doc.getElementById("accept-wait");
    if (!wait) return;
    wait.innerHTML = acceptWaitNote(state);
    const retry = doc.getElementById("accept-review-retry");
    if (!retry) return;
    retry.addEventListener("click", () => {
      for (const id of state.failed) delete form.outcomes[id];
      for (const id of state.failed) loadAcceptReview(form, id, eligible);
      paintAcceptReadiness(form);
    });
  }


  // governs: B-67003c84, B-31c84012, B-5dfcd159
  function loadAcceptReview(form, id, eligible) {
      read("status", false, { name: "goal", value: id })
        .then((answer) => answer, (error) => ({ ok: false, message: String(error && error.message || error) }))
        .then((answer) => {
          form.outcomes[id] = answer && typeof answer === "object" ? answer : { ok: false, message: "no answer" };
          rememberStatuses(answer);
          if (completeReview(answer, id)) {
            const row = form.goals.find(goal => goal.id === id);
            if (row && !row.reviewed) row.reviewed = answer.before_you_accept.digest;
          }
          const host = overlay === form ? doc.getElementById("accept-outcomes") : null;
          if (host) host.innerHTML = acceptOutcomes(eligible, form.outcomes);
          paintAcceptReadiness(form);
        });
  }

  /**
   * Show the result. Re-read only when a row is known to have succeeded: an
   * unknown outcome offers the person a read of their own (#batch-reread)
   * rather than one the batch starts. loadRoute keeps the overlay, so the
   * result survives the re-render without being written anywhere.
   */
  // governs: B-ca00cb4d
  function finishBatch(result) {
    overlay = { kind: "batch-result", result };
    renderOverlay();
    if (result.succeeded.length && currentRoute) loadRoute(currentRoute);
  }

  // governs: B-ca00cb4d, B-5dfcd159
  function wireAcceptOverlay() {
    const field = doc.getElementById("accept-approver");
    const line = doc.getElementById("accept-line");
    if (field && line) {
      // The line shows the name as typed, before anything is authorized.
      field.addEventListener("input", () => {
        line.textContent = acceptLine(line.dataset.goal, field.value);
      });
    }
    const cancel = doc.getElementById("accept-cancel");
    if (cancel) {
      cancel.addEventListener("click", () => {
        overlay = null;
        renderOverlay();
      });
    }
    const submit = doc.getElementById("accept-submit");
    if (submit && overlay && overlay.kind === "accept-form") {
      // Bound to the form it was wired for: a click that arrives once that
      // form is no longer the one on screen submits nothing.
      const form = overlay;
      submit.addEventListener("click", async () => {
        if (overlay !== form) return;
        const name = field ? field.value.trim() : "";
        if (!name) {
          const host = doc.getElementById("overlay");
          if (host) host.insertAdjacentHTML("beforeend", '<p class="refusal-code">A name is required. The controller refuses goal accept without one.</p>');
          return;
        }
        const eligible = planBatch(latestGoals(form), form.goalIds).eligible;
        const pendingReview = eligible.some(id => !completeReview(form.outcomes[id], id));
        if (pendingReview) {
          for (const id of eligible) if (!form.outcomes[id]) loadAcceptReview(form, id, eligible);
          const host = doc.getElementById("overlay");
          if (host) host.insertAdjacentHTML("beforeend", '<p class="refusal-code">Complete controller reviews must finish loading before authorization. Reopen the form if a read failed.</p>');
          return;
        }
        rememberedName = name;
        const { goalIds, from } = form;
        // Eligibility is judged against what the screen read LAST, not what it
        // had when the form opened: a re-read in between may have moved a row
        // either way.
        const goals = latestGoals(form);
        submit.disabled = true;
        // Phase one runs nothing: it holds and names a card per eligible row,
        // so the confirm panel can show each complete line before any runs.
        const batch = await prepareBatch({ post, goals, goalIds, approvedBy: name, from });
        if (!batch.prepared.length) return finishBatch(await executeBatch({ post, batch }));
        overlay = { kind: "accept-confirm", batch };
        renderOverlay();
      });
    }
    const run = doc.getElementById("accept-run");
    if (run && overlay && overlay.kind === "accept-confirm") {
      const confirming = overlay;
      run.addEventListener("click", async () => {
        if (overlay !== confirming) return;
        run.disabled = true;
        finishBatch(await executeBatch({ post, batch: confirming.batch }));
      });
    }
    const discard = doc.getElementById("accept-discard");
    if (discard && overlay && overlay.kind === "accept-confirm") {
      const confirming = overlay;
      discard.addEventListener("click", async () => {
        if (overlay !== confirming) return;
        // Release every named card; nothing ran and nothing will.
        for (const row of confirming.batch.prepared) await post("/api/approvals/discard", { card: row.card.id });
        overlay = null;
        renderOverlay();
      });
    }
    const reread = doc.getElementById("batch-reread");
    if (reread) {
      // The person asked for it: a read, never a retry, and the result stays.
      reread.addEventListener("click", () => {
        if (currentRoute) loadRoute(currentRoute);
      });
    }
    const ack = doc.getElementById("batch-ack");
    if (ack) {
      // Closes the result. It does not retry and does not write.
      ack.addEventListener("click", () => {
        overlay = null;
        renderOverlay();
      });
    }
  }

  /**
   * The Accept control on goal detail. One delegated listener on <main>, like
   * the write actions below. The multi-select bar this also served belonged to
   * the Goals list, which the Pipeline replaced; one goal at a time is the
   * only way in now, and it runs through the same batch of one.
   */
  // governs: B-d12c8443, B-67003c84
  function wireAcceptActions() {
    const main = doc.querySelector("main");
    if (!main) return;
    main.addEventListener("click", (event) => {
      const at = (selector) => (event.target && event.target.closest ? event.target.closest(selector) : null);
      const detail = at("[data-accept-goal]");
      if (detail) {
        // The panel opens above the fold; the button stays marked so the click
        // that opened it reads as having landed.
        detail.classList?.add?.("pressed");
        const id = detail.dataset.acceptGoal;
        openAcceptForm([{ id, status: detail.dataset.status, ...(detail.dataset.reviewed ? { reviewed: detail.dataset.reviewed } : {}) }], [id], "detail");
      }
    });
  }

  /**
   * The Cost screen's period toggle.
   *
   * Week and month are re-bucketed from the read already in hand, so they
   * repaint without touching the controller. Release is a different read —
   * `cost --release R` rather than `cost --all` — so crossing that line
   * re-reads. The choice is this browser's own and survives a reload.
   */
  // governs: B-0df28351
  function wireCostActions() {
    const main = doc.querySelector("main");
    if (!main) return;
    main.addEventListener("click", (event) => {
      const button = event.target && event.target.closest ? event.target.closest("[data-cost-period]") : null;
      if (!button || button.disabled) return;
      const next = button.dataset.costPeriod;
      const state = costRef.current;
      if (next === state.period) return;
      const crosses = (next === "release") !== (state.period === "release");
      state.period = next;
      writeRaw(KEYS.costPeriod, next);
      if (crosses) {
        state.roles = new Map();
        state.rolesStatus = "idle";
        loadRoute(currentRoute);
        return;
      }
      const mine = generation;
      renderMain();
      fillCostRoles(state, mine, () => {
        if (mine === generation && settledGeneration === generation && currentRoute && currentRoute.path === "cost") renderMain();
      });
    });
  }

  /**
   * The role split for the goals the Cost table lists.
   *
   * Roles are on `cost --goal G` alone, one read each, and the server runs one
   * controller command at a time — so these go one after another, after the
   * first paint, and the bar fills in as they land rather than holding the
   * screen.
   */
  // governs: B-a2debfa4, B-1a29c758
  async function fillCostRoles(state, mine, repaint) {
    if (!currentData || currentData.ok === false) return;
    const { rows } = bucket(currentData.rows, state.period, Date.parse(currentData.now));
    const wanted = expensive(rows, state.roleRows).map(({ row }) => row.goal_id);
    const missing = wanted.filter((id) => !state.roles.has(id));
    if (!missing.length) return;
    state.rolesStatus = "loading";
    for (const id of missing) {
      if (mine !== generation) return;
      try {
        const response = await fetchImpl(`/api/cost?goal=${encodeURIComponent(id)}`);
        const answer = await response.json();
        if (mine !== generation) return;
        state.roles.set(id, answer);
      } catch (error) {
        if (mine !== generation) return;
        state.roles.set(id, { ok: false, code: "read_failed", message: String((error && error.message) || error) });
      }
      repaint();
    }
    if (mine !== generation) return;
    state.rolesStatus = "ready";
    repaint();
  }

  /**
   * The Pipeline home's controls: the Needs-you strip, the per-thread
   * chevrons, "Show finished work" and the two "Show all" buttons.
   *
   * One delegated listener on <main>, like the accept and write actions. Each
   * control that is a preference is written through to this browser's own
   * storage as it is used, so the map reads the same way on the next visit;
   * the two "Show all" buttons are not preferences and are not stored.
   */
  // governs: B-a78f4b84
  function wirePipelineActions() {
    const main = doc.querySelector("main");
    if (!main) return;
    main.addEventListener("click", (event) => {
      const at = (selector) => (event.target && event.target.closest ? event.target.closest(selector) : null);
      const state = pipelineRef.current;
      if (at("[data-needs-toggle]")) {
        state.needsCollapsed = !state.needsCollapsed;
        writeFlag(KEYS.needsCollapsed, state.needsCollapsed);
        renderMain();
        return;
      }
      if (at("[data-needs-all]")) {
        state.showAllNeeds = true;
        renderMain();
        return;
      }
      // Opening a needs card reveals that group's goals. Accepting is done on
      // each goal's own screen, where the "Before you accept" list is printed.
      const needOpen = at("[data-need-open]");
      if (needOpen) {
        const key = needOpen.getAttribute("data-need-open") || "";
        if (state.openNeeds.has(key)) state.openNeeds.delete(key);
        else state.openNeeds.add(key);
        renderMain();
        return;
      }
      if (at("[data-threads-all]")) {
        state.showAllThreads = true;
        renderMain();
        return;
      }
      if (at("[data-show-finished]")) {
        state.showFinished = !state.showFinished;
        writeFlag(KEYS.showFinished, state.showFinished);
        renderMain();
        return;
      }
      if (at("[data-collapse-all]")) {
        const keys = [...main.querySelectorAll("[data-thread]")].map((node) => node.dataset.thread);
        const everyOne = keys.length && keys.every((key) => state.collapsed.has(key));
        state.collapsed = everyOne ? new Set() : new Set(keys);
        writeSet(KEYS.threadsCollapsed, state.collapsed);
        renderMain();
        return;
      }
      const row = at("[data-thread]");
      if (row) {
        const key = row.dataset.thread;
        const next = new Set(state.collapsed);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        state.collapsed = next;
        writeSet(KEYS.threadsCollapsed, next);
        renderMain();
      }
    });
  }

  /** Ask the server to hold an invocation, and show the card it issues. */
  // governs: B-fb3f721a
  async function beginWrite(command, flags) {
    showCard(await post("/api/invoke", { command, flags }));
  }

  /**
   * Any element carrying `data-write` starts an invocation. One delegated
   * listener on <main> rather than a listener per button, so a screen that
   * re-renders does not need re-wiring.
   */
  // governs: B-fb3f721a, B-7e60205e
  function wireWriteActions() {
    const main = doc.querySelector("main");
    if (!main) return;
    main.addEventListener("click", (event) => {
      const target = event.target && event.target.closest
        ? event.target.closest("[data-write]")
        : null;
      if (!target) return;
      const command = target.dataset.write;
      const flags = {};
      for (const [key, value] of Object.entries(target.dataset)) {
        if (key !== "write" && key !== "reasonInput") flags[key] = value;
      }
      // A slice decision's reason is typed beside its buttons; the card shows
      // it, and the controller refuses one under twenty characters.
      if (target.dataset.reasonInput) {
        const input = doc.getElementById(target.dataset.reasonInput);
        flags.reason = input ? input.value : "";
      }
      beginWrite(command, flags);
    });
  }

  // governs: B-25a1bb77, B-3424c468
  function wireModelSettings() {
    const main = doc.querySelector("main");
    const applyModelField = (target) => {
      if (currentRoute?.path !== "settings" || !settingsDraft || settingsBusy || overlay?.kind === "models-confirm") return;
      if (target.id === "models-approver") { settingsDraft.name = target.value; return; }
      const { modelRole, index, field } = target.dataset || {};
      if (!MODEL_ROLES.includes(modelRole) || !["provider", "model", "reasoning", "format", "endpoint", "api_key_env"].includes(field)) return;
      const rung = settingsDraft.roles[modelRole][Number(index)];
      if (!rung) return;
      const wasLocal = rung.provider === "local";
      const wasLevels = reasoningLevelsFor(rung.provider);
      rung[field] = target.value;
      if (field === "provider" && (wasLocal !== (target.value === "local") || wasLevels !== reasoningLevelsFor(target.value))) renderMain();
    };
    main.addEventListener("input", event => applyModelField(event.target));
    main.addEventListener("change", event => applyModelField(event.target));
    main.addEventListener("click", async event => {
      const target = event.target.closest?.("[data-model-action]");
      if (!target || currentRoute?.path !== "settings" || !settingsDraft || settingsBusy || overlay?.kind === "models-confirm") return;
      const { modelAction, role, index } = target.dataset;
      if (modelAction !== "save") {
        if (editModelDraft(settingsDraft, role, modelAction, Number(index))) renderMain();
        return;
      }
      settingsBusy = true;
      target.disabled = true;
      const batch = await prepareModelSave(post, settingsDraft);
      settingsBusy = false;
      target.disabled = false;
      if (!batch.ok) {
        const message = doc.getElementById("models-message");
        if (message) message.textContent = `${batch.code}: ${batch.message}`;
        return;
      }
      overlay = { kind: "models-confirm", batch };
      renderOverlay();
    });
  }

  // governs: B-3424c468
  function wireModelOverlay() {
    const run = doc.getElementById("models-run");
    if (run && overlay?.kind === "models-confirm") run.addEventListener("click", async () => {
      if (settingsBusy) return;
      settingsBusy = true;
      run.disabled = true;
      const results = await executeModelSave(post, overlay.batch);
      settingsBusy = false;
      overlay = { kind: "models-result", results };
      renderOverlay();
      if (currentRoute?.path === "settings") {
        if (results.every(row => row.ok)) await loadRoute(currentRoute);
        else renderMain();
      }
    });
    const discard = doc.getElementById("models-discard");
    if (discard && overlay?.kind === "models-confirm") discard.addEventListener("click", async () => {
      if (settingsBusy) return;
      settingsBusy = true;
      try {
        for (const row of overlay.batch.prepared) await post("/api/approvals/discard", { card: row.card.id });
        overlay = null;
      } catch (error) {
        overlay = { kind: "models-result", results: [{ role: "Discard", ok: false, code: "request_failed", message: String(error.message || error) }] };
      }
      settingsBusy = false;
      renderOverlay();
    });
    const ack = doc.getElementById("models-ack");
    if (ack && overlay?.kind === "models-result") ack.addEventListener("click", () => { overlay = null; renderOverlay(); });
  }

  // governs: B-ba2a2b4f
  /**
   * Fills in the Outcomes screen's defect marks after it has already painted.
   *
   * `bugs` is the only read that names an open defect and it costs ~19s here,
   * so it is never on the path to first paint. Its rows name the behavior the
   * defect falsifies and nothing above it, so each one is located in the
   * catalog to find the outcome it supports — one small read per defect, of
   * which a real workspace has a handful. A failure leaves the marks unread
   * and says so; it never degrades to zero.
   */
  // governs: B-e36799bc
  async function fillOutcomeDefects(state, repaint) {
    state.defectsStatus = "loading";
    const json = async (path) => (await fetchImpl(path)).json();
    try {
      const bugs = await json("/api/bugs");
      if (bugs.ok === false) throw new Error(bugs.message || bugs.code || "the bugs read was refused");
      const defects = Array.isArray(bugs.defects) ? bugs.defects : [];
      const placements = await Promise.all(defects.map(async (row) => {
        const id = String(row.behavior_id || "");
        if (!id) return {};
        try {
          const found = await json(`/api/behaviors?behavior=${encodeURIComponent(id)}`);
          return locate(found.groups, id) || {};
        } catch (error) {
          return {};
        }
      }));
      state.defects = defectTally(placements);
      state.defectsStatus = "ready";
    } catch (error) {
      state.defectsStatus = "failed";
    }
    repaint();
  }

  function wireMain(route) {
    if (route.path === "outcomes") {
      const main = doc.querySelector("main");
      const state = outcomesRef.current;
      // renderMain replaces <main>'s contents, not the element, so the
      // listener is attached once per DOM element rather than once per
      // render — otherwise a toggle after three repaints fires four times
      // and the row opens and shuts again.
      const repaint = () => {
        if (settledGeneration !== generation || !currentRoute || currentRoute.path !== "outcomes") return;
        renderMain();
      };
      if (!main || outcomesWired.has(main)) return;
      outcomesWired.add(main);
      main.addEventListener("click", (event) => {
        const areaButton = event.target.closest?.("[data-area]");
        if (areaButton) {
          const id = areaButton.dataset.area;
          if (!id || id === state.area) return;
          state.area = id;
          state.open = null;
          writeRaw(KEYS.outcomesArea, id);
          repaint();
          return;
        }
        const head = event.target.closest?.("[data-outcome]");
        if (!head) return;
        const id = head.dataset.outcome;
        if (state.open === id) {
          state.open = null;
          repaint();
          return;
        }
        state.open = id;
        // The expansion is a read of its own, paid for only now. The row
        // opens immediately and says it is reading; the body arrives after.
        if (!state.details.has(id) && !state.loading.has(id)) {
          state.loading.add(id);
          fetchImpl(`/api/outcome%20show?outcome=${encodeURIComponent(id)}`)
            .then((response) => response.json())
            .catch((error) => ({ ok: false, code: "read_failed", message: String((error && error.message) || error) }))
            .then((detail) => {
              state.loading.delete(id);
              state.details.set(id, detail);
              if (state.open === id) repaint();
            });
        }
        repaint();
      });
      return;
    }
    if (route.path === "defects") {
      const main = doc.querySelector("main");
      main.addEventListener("click", (event) => {
        const button = event.target.closest?.("[data-defect-filter]");
        if (!button) return;
        const choice = button.dataset.defectFilter;
        if (!DEFECT_FILTER_KEYS.includes(choice) || choice === defectFilterRef.current) return;
        defectFilterRef.current = choice;
        writeRaw(KEYS.defectFilter, choice);
        // The rows are already in hand: the filter chooses among the read's
        // own defects, so switching it re-renders rather than re-reads.
        renderMain();
        wireMain(route);
      });
    }
  }

  /** Called once per loadRoute, on a freshly (re)built <main> and header. */
  function wireControls(route) {
    wireHeader(route);
    wireMain(route);
  }

  /* c8 ignore start -- real DOM traversal (closest/querySelectorAll/dataset)
     the fake-DOM test harness doesn't model; tabsScreen itself, the only
     logic here with a wrong answer to give, is fully covered directly. */
  function wireTabs() {
    const main = doc.querySelector("main");
    main.addEventListener("click", (event) => {
      const button = event.target.closest?.(".tab");
      if (!button) return;
      const target = button.dataset.tab;
      for (const panel of main.querySelectorAll(".tab-panel")) panel.hidden = panel.dataset.panel !== target;
      for (const tab of main.querySelectorAll(".tab")) tab.setAttribute("aria-selected", String(tab === button));
    });
  }
  /* c8 ignore stop */

  // governs: B-1a29c758, B-25a1bb77, B-ebc4596e, B-3bec4bbf
  async function loadRoute(route) {
    const mine = ++generation;
    const requestedCostRelease = route.path === "cost" && costRef.current.period === "release"
      ? pipelineRef.current.release
      : null;
    const root = doc.getElementById("root");
    root.innerHTML = `<div id="header"><header>${chrome(route.path)}</header></div>`
      + `<div id="overlay"></div><main class="loading">Reading…</main>`;
    wireControls(route);
    wireTabs();
    wireWriteActions();
    wireAcceptActions();
    wirePipelineActions();
    wireCostActions();
    wireModelSettings();
    // An overlay outlives the route: a batch result stays on screen across
    // the re-read its own success asked for.
    renderOverlay();
    const param = route.paramName ? { name: route.paramName, value: route.paramValue } : null;
    // A plan, goal or idea screen renders markdown: the libraries load once
    // per page load, alongside the read, and settle to ready or unavailable
    // (never later than formatting.js's timeout) before the screen renders.
    const readAt = Date.now();
    const [data, , extra] = await Promise.all([
      route.refusal || read(route.command, route.scoped, param),
      route.formatted ? loadFormattingImpl({ doc }) : null,
      companionReads(route),
    ]);
    // A newer navigation started while this fetch was in flight — its own
    // `loadRoute` call already owns the DOM, and committing this result now
    // would silently overwrite it with stale data for the wrong screen.
    if (mine !== generation) return;
    // fillReleases() may have cleared a stale remembered release while this
    // Cost read was in flight with ?release=<stale>; re-read with all goals.
    if (requestedCostRelease && pipelineRef.current.release !== requestedCostRelease) {
      costRef.current.roles = new Map();
      costRef.current.rolesStatus = "idle";
      return loadRoute(route);
    }
    settledGeneration = mine;
    currentRoute = route;
    // The clock fields let the checkpoint panel keep counting down from the
    // controller's own remaining time; without them it renders that time as
    // the read stated it, which is what the tests hold it to.
    currentData = data && data.ok !== false && Object.keys(extra).length
      ? Object.assign({}, data, extra, { read_at_ms: readAt, now_ms: Date.now() })
      : data;
    if (route.path === "settings") settingsDraft = data.ok && data.models ? modelDraft(data.models) : null;
    rememberStatuses(data);
    updateBar(currentData, readAt);
    paintHeader(route);
    doc.querySelector("main").className = "";
    renderMain();
    fillReleases();
    // The defect marks start only now, after the screen is on the page. The
    // `bugs` read takes tens of seconds against a real workspace and the
    // server runs one command at a time, so starting it any earlier would
    // queue ahead of the reads the first paint is waiting for.
    // The role split starts only now, for the same reason the defect marks
    // do: one read per table row, behind the read this paint waited for.
    if (route.path === "cost") {
      fillCostRoles(costRef.current, mine, () => {
        if (mine === generation && settledGeneration === generation && currentRoute && currentRoute.path === "cost") renderMain();
      });
    }
    if (route.path === "outcomes" && outcomesRef.current.defectsStatus === "idle") {
      fillOutcomeDefects(outcomesRef.current, () => {
        if (settledGeneration === generation && currentRoute && currentRoute.path === "outcomes") renderMain();
      });
    }
  }

  // governs: B-c78fd044, B-ebc4596e
  function router() {
    return loadRoute(routeForHash(doc.defaultView.location.hash, routes));
  }

  return { router, loadRoute, renderMain, routes, scopeRef, get generation() { return generation; } };
}

/* c8 ignore start -- exercised through a browser, not the test harness */
// governs: none
if (typeof window !== "undefined") {
  const app = createApp({ doc: document, fetchImpl: window.fetch.bind(window) });
  window.addEventListener("hashchange", app.router);
  app.router();
}
/* c8 ignore stop */
