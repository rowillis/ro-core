// Process designer: Rodney Willis
// The branch map of section 3.2, as geometry and then as markup.
//
// The prototype does not draw a thread as four columns of text. It draws a
// git-graph: one trunk from the idea through the plan, a curved fork to each
// goal's own lane, and a line continuing right to an Accepted node once a
// person has signed off. The lane positions are fixed pixels, not a flexible
// grid, because the whole point is that lane 3 of row 9 is under lane 3 of
// row 2 — a reader scans the Goals column down the page and the column does
// not move.
//
// Geometry is separated from markup on purpose: `buildBranch` returns plain
// data a test can assert on without a browser, and `branchHtml` turns that
// into one SVG plus the absolutely-positioned labels that sit over it. Text
// in SVG cannot wrap, clamp or ellipsise, which is why every label is HTML.
import { escapeHtml } from "./render.js";
import { displayFor } from "./status-vocab.js";

/**
 * A geometry: the lane x positions, the lane height, and the goal label's
 * width. The prototype draws the same map twice at two sizes — tighter on the
 * home screen, where fifteen threads stack, and roomier on a thread screen,
 * where there is one. Nothing but these numbers differs, so they are a
 * parameter rather than a second renderer.
 */
// governs: B-beebf84b
function geometry({ bx, lh, gw, svgW }) {
  const laneY = (lane) => TOP + lane * lh;
  return Object.freeze({
    bx: Object.freeze(bx),
    lh,
    gw,
    svgW,
    labelEnd: bx.goal + 16 + gw,
    laneY,
    canvasHeight: (lanes) => TOP + (Math.max(1, lanes) - 1) * lh + 22,
  });
}

/** The trunk's y offset. The same at both sizes. */
// governs: B-beebf84b
export const TOP = 62;

/**
 * The home screen's map: fifteen threads stacked, so lanes sit close.
 *
 * Wider than the prototype drew it, and the lane taller. The thread's name no
 * longer takes a 200px rail beside the map — it is a header over the whole
 * row — so that width came back to the columns, which is where the text that
 * gets cut off lives. The lane grew because a goal's release sits under its
 * title now rather than beside it.
 */
// governs: B-beebf84b
export const HOME = geometry({ bx: { idea: 18, plan: 220, goal: 450, acc: 1240 }, lh: 44, gw: 660, svgW: 1420 });

/** One thread's own map, with room to read the goal titles in full. */
// governs: B-beebf84b
export const THREAD = geometry({ bx: { idea: 18, plan: 240, goal: 470, acc: 1300 }, lh: 48, gw: 700, svgW: 1480 });

/** Kept for the callers that only ever draw the home map. */
// governs: B-beebf84b
export const BX = HOME.bx;
// governs: B-beebf84b
export const LH = HOME.lh;
// governs: B-beebf84b
export const GW = HOME.gw;
// governs: B-beebf84b
export const SVG_W = HOME.svgW;
// governs: B-beebf84b
export const LABEL_END = HOME.labelEnd;
// governs: B-beebf84b
export const laneY = HOME.laneY;
// governs: B-beebf84b
export const canvasHeight = HOME.canvasHeight;

/** Where the four column headings sit, and where a collapsed row's pills do. */
// governs: B-beebf84b
export const COLS = [
  { x: 10, label: "Idea" },
  { x: 212, label: "Plan" },
  { x: 442, label: "Goals" },
  { x: 1210, label: "Accepted" },
];

// governs: none
const MUTED = "var(--color-neutral-400)";
// governs: none
const FAINT = "var(--color-neutral-500)";

/**
 * Everything that gets a lane of its own beneath a thread: each goal, then
 * each plan slice nobody has turned into a goal. Accepted goals keep their
 * lane here — the home map's `keepAccepted` — because a row that drops them
 * loses the line that ends at Accepted, which is the one thing the reader is
 * looking for when they ask what finished.
 */
// governs: B-beebf84b
export function itemsOf(thread) {
  const goals = (thread.goals || []).map((goal) => {
    const display = displayFor(goal.status);
    // The release alone. The status word was here too, and said in text what
    // the dot already says in colour — a line of "Satisfied, needs your OK"
    // beside every warning-coloured stop, taking width from the one thing a
    // reader actually needs to tell two goals apart: the title.
    const sub = goal.release || "";
    return {
      kind: "goal",
      id: goal.id,
      title: goal.title || goal.id,
      status: goal.status,
      display,
      sub,
      href: `#/goal/${encodeURIComponent(goal.id)}`,
    };
  });
  const slices = (thread.slices || []).map((slice) => ({
    kind: "slice",
    title: `Slice ${slice.slice}`,
    display: displayFor("unemitted"),
    sub: [slice.state, slice.planTitle || slice.plan].filter(Boolean).join(" · "),
    href: `#/thread/${encodeURIComponent(thread.key)}`,
  }));
  return [...goals, ...slices];
}

/** A curved fork: down the origin's x, then a quarter turn into the lane. */
// governs: B-beebf84b
export function forkPath(x0, from, to, xEnd, geom = HOME) {
  const y0 = geom.laneY(from);
  const y1 = geom.laneY(to);
  if (from === to) return `M${x0} ${y0} L${xEnd} ${y1}`;
  return `M${x0} ${y0} L${x0} ${y1 - 10} Q${x0} ${y1} ${x0 + 10} ${y1} L${xEnd} ${y1}`;
}

// governs: B-beebf84b
const stop = (geom, x, lane, display, { big = false } = {}) => ({
  cx: x,
  cy: geom.laneY(lane),
  r: big ? 8 : 7,
  halo: display.halo,
  color: display.color,
  hollow: display.fill !== "filled",
  dashed: display.fill === "dashed",
  label: display.label,
});

/**
 * One thread as lanes, paths, stops and labels.
 *
 * The shape is deliberately flat data: a test asserts that a satisfied goal
 * produces a dashed path ending in a hollow warning stop at the Accepted
 * column without rendering anything, and the renderer below cannot disagree
 * with that because it has no geometry of its own.
 */
// governs: B-beebf84b
export function buildBranch(thread, { showRemainder = true, geom = HOME } = {}) {
  const { bx: BX, gw: GW, labelEnd: LABEL_END, laneY } = geom;
  const items = itemsOf(thread);
  const paths = [];
  const stops = [];
  const labels = [];
  const rollup = thread.rollup || displayFor("ready");

  const hasIdea = Boolean(thread.idea);
  const plan = (thread.plans || [])[0] || null;
  const planCount = (thread.plans || []).length;

  if (hasIdea) {
    const display = displayFor(thread.idea.lifecycle || "open");
    stops.push(stop(geom, BX.idea, 0, display));
    labels.push({
      kind: "stage", x: BX.idea - 8, y: laneY(0) - 56, w: 215,
      over: "Idea", text: thread.idea.title || thread.idea.id,
      color: "inherit", href: `#/idea/${encodeURIComponent(thread.idea.id)}`,
    });
  }

  if (plan) {
    if (hasIdea) paths.push({ d: forkPath(BX.idea, 0, 0, BX.plan, geom), color: rollup.color, dashed: false });
    const display = displayFor(plan.status);
    stops.push(stop(geom, BX.plan, 0, display));
    labels.push({
      kind: "stage", x: BX.plan - 8, y: laneY(0) - 56, w: 215,
      over: planCount > 1 ? `Plan · ${planCount} plans` : "Plan",
      text: plan.title || plan.plan,
      color: "inherit", href: `#/plan/${encodeURIComponent(plan.plan)}`,
    });
  } else if (hasIdea) {
    labels.push({
      kind: "stage", x: BX.plan - 8, y: laneY(0) - 56, w: 215,
      over: "Plan", text: "not planned yet", color: FAINT, href: null,
    });
  }

  // Where a goal's fork leaves the trunk. With neither idea nor plan the
  // thread starts at its goal, so there is nothing to fork from.
  const originX = plan ? BX.plan : hasIdea ? BX.idea : null;

  items.forEach((item, lane) => {
    const display = item.display;
    if (originX !== null) {
      paths.push({ d: forkPath(originX, 0, lane, BX.goal, geom), color: display.color, dashed: item.kind === "slice" });
    }
    stops.push(stop(geom, BX.goal, lane, display, { big: display.key !== "queued" }));
    labels.push({
      kind: "lane", x: BX.goal + 16, y: laneY(lane) - 10, w: GW,
      text: item.title, sub: item.sub, color: display.color, subColor: FAINT, href: item.href,
    });

    if (item.status === "satisfied") {
      paths.push({ d: `M${LABEL_END + 4} ${laneY(lane)} L${BX.acc} ${laneY(lane)}`, color: display.color, dashed: true });
      stops.push(stop(geom, BX.acc, lane, { ...display, fill: "dashed" }));
      labels.push({
        kind: "lane", x: BX.acc - 98, y: laneY(lane) - 10, w: 72,
        text: "Your OK", sub: "", color: display.color, subColor: FAINT, href: item.href,
      });
    } else if (item.status === "accepted") {
      const done = displayFor("accepted");
      paths.push({ d: `M${LABEL_END + 4} ${laneY(lane)} L${BX.acc} ${laneY(lane)}`, color: done.color, dashed: false });
      stops.push(stop(geom, BX.acc, lane, done));
    }
  });

  // An idea still open with a plan drawn from it keeps a remainder: the part
  // of the need no plan has taken up yet. It gets a lane of its own below the
  // goals, dashed, so a reader does not read the plan as the whole idea.
  let lanes = Math.max(1, items.length);
  const remainder = showRemainder && hasIdea && plan && thread.idea.lifecycle === "open";
  if (remainder) {
    const lane = items.length || 1;
    const display = displayFor("unemitted");
    paths.push({ d: forkPath(BX.idea, 0, lane, BX.plan, geom), color: display.color, dashed: true });
    stops.push(stop(geom, BX.plan, lane, display));
    labels.push({
      kind: "lane", x: BX.plan + 16, y: laneY(lane) - 10, w: 215,
      text: "the rest of the idea", sub: "no plan yet", color: MUTED, subColor: FAINT, href: null,
    });
    lanes = lane + 1;
  }

  return { lanes, width: geom.svgW, height: geom.canvasHeight(lanes), paths, stops, labels };
}

// governs: none
function pathHtml(path) {
  const dash = path.dashed ? ` stroke-dasharray="6 6"` : "";
  return `<path d="${escapeHtml(path.d)}"${dash} style="stroke:${escapeHtml(path.color)};stroke-width:3;fill:none;stroke-linecap:round"/>`;
}

// governs: none
function stopHtml(item) {
  const halo = item.halo
    ? `<circle cx="${item.cx}" cy="${item.cy}" r="12" style="fill:${escapeHtml(item.color)};opacity:.3"/>`
    : "";
  const fill = item.hollow ? "var(--color-bg)" : item.color;
  const dash = item.dashed ? ` stroke-dasharray="3 3"` : "";
  return `${halo}<circle cx="${item.cx}" cy="${item.cy}" r="${item.r}"${dash}`
    + ` style="fill:${escapeHtml(fill)};stroke:${escapeHtml(item.color)};stroke-width:3">`
    + `<title>${escapeHtml(item.label)}</title></circle>`;
}

// governs: none
function labelHtml(label) {
  const inner = label.kind === "stage"
    ? `<span class="bm-kind">${escapeHtml(label.over)}</span>`
      + `<span class="bm-stage-text">${escapeHtml(label.text)}</span>`
    : `<span class="bm-lane-text">${escapeHtml(label.text)}</span>`
      + (label.sub ? `<span class="bm-lane-sub" style="color:${escapeHtml(label.subColor)}">${escapeHtml(label.sub)}</span>` : "");
  const style = `left:${label.x}px;top:${label.y}px;width:${label.w}px;color:${escapeHtml(label.color)}`;
  const cls = `bm-label bm-${label.kind}`;
  if (!label.href) return `<div class="${cls}" style="${style}">${inner}</div>`;
  return `<a class="${cls}" style="${style}" href="${escapeHtml(label.href)}">${inner}</a>`;
}

/** One row's canvas: the SVG, then the labels over it. */
// governs: B-beebf84b
export function branchHtml(branch) {
  const svg = `<svg class="bm-svg" width="${branch.width || SVG_W}" height="${branch.height}" aria-hidden="true">`
    + branch.paths.map(pathHtml).join("")
    + branch.stops.map(stopHtml).join("")
    + `</svg>`;
  return `<div class="bm-canvas" style="height:${branch.height}px">${svg}${branch.labels.map(labelHtml).join("")}</div>`;
}

/**
 * The four column headings, once, above every row. The home map's headings
 * are the prototype's literal x positions; any other geometry derives them
 * from its own lanes, so a heading never drifts off the column it names.
 */
// governs: B-beebf84b
export function columnsHtml(geom = HOME) {
  const cols = geom === HOME ? COLS : [
    { x: geom.bx.idea - 8, label: "Idea" },
    { x: geom.bx.plan - 8, label: "Plan" },
    { x: geom.bx.goal - 8, label: "Goals" },
    { x: geom.bx.acc - 30, label: "Accepted" },
  ];
  return `<div class="bm-cols">`
    + cols.map((col) => `<span class="bm-col" style="left:${col.x}px">${escapeHtml(col.label)}</span>`).join("")
    + `</div>`;
}

/**
 * The legend. Six entries, because six dot treatments carry meaning on this
 * screen and a reader who has not been told what a dashed ring means cannot
 * work it out from the map.
 */
// governs: B-beebf84b
export function legendHtml() {
  const entries = [
    ["running", "Running"],
    ["satisfied", "Needs your OK"],
    ["accepted", "Accepted"],
    ["queued", "Queued"],
    ["unplanned", "Not a goal yet"],
    ["defect", "Open defect"],
  ];
  return `<div class="bm-legend">`
    + entries.map(([key, word]) => {
      const display = displayFor(
        key === "running" ? "active"
          : key === "queued" ? "ready"
            : key === "unplanned" ? "unemitted"
              : key === "defect" ? "failed" : key,
      );
      const cls = `bm-key bm-key-${display.fill}${display.halo ? " bm-key-halo" : ""}`;
      return `<span class="bm-legend-item"><span class="${cls}" style="--dot-color:${escapeHtml(display.color)}"></span>${escapeHtml(word)}</span>`;
    }).join("")
    + `</div>`;
}
