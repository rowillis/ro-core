// Process designer: Rodney Willis
// Markdown and Mermaid for the plan, goal and idea screens.
//
// The three browser libraries load from jsdelivr at runtime, pinned to exact
// versions, each through a <script> element carrying its Subresource
// Integrity hash and crossorigin="anonymous": the browser refuses to run a
// file whose bytes do not match. This module is the only place the URLs and
// hashes live; an upgrade edits LIBRARIES and nothing else. Nothing is
// vendored, nothing enters package.json, and the Node server never fetches
// them.
//
// mermaid is loaded as its IIFE build (dist/mermaid.min.js, which assigns
// globalThis.mermaid), not its ESM build. The ESM entry is fetched through
// import(), which takes no integrity attribute, and it pulls dozens of
// chunk files that no hash in this module would cover. The IIFE build is one
// file, so one SRI hash covers every byte of mermaid that runs.
//
// Rechecked 2026-11-15. marked is 18.2.0, DOMPurify is 3.4.18, and
// mermaid is 12.3.0. Each is the latest stable release on its current major.
//
// The screens stay synchronous string renderers. The router awaits
// loadFormatting() before it renders a plan, goal or idea, and renderMarkdown
// reads what that load left behind; drawDiagrams runs after the HTML is in
// the DOM, because mermaid measures real elements.
import { escapeHtml } from "./render.js";

// governs: B-bf743fc8
export const LIBRARIES = Object.freeze({
  marked: Object.freeze({
    url: "https://cdn.jsdelivr.net/npm/marked@18.2.0/lib/marked.umd.js",
    integrity: "sha384-DDYDxilZ1LlqPSbaRHlrwh12h+3fUewuQj7HjscrZIWt5bGyQ+n0DHtIoZE3i3zU",
    global: "marked",
  }),
  dompurify: Object.freeze({
    url: "https://cdn.jsdelivr.net/npm/dompurify@3.4.18/dist/purify.min.js",
    integrity: "sha384-lkArbWjiZKuE+bzKbj1vOEF7DKYBDNvgwZMCt5OH8bdRB92zpzyNska9Q/XKPHQD",
    global: "DOMPurify",
  }),
  mermaid: Object.freeze({
    url: "https://cdn.jsdelivr.net/npm/mermaid@12.3.0/dist/mermaid.min.js",
    integrity: "sha384-HHW54r639fK42Ip0coGF3mz8oSiGn0eEoWNTLs75X7H63pLSDBa0Tqs0RwGmLlXE",
    global: "mermaid",
  }),
});

// A load that has not settled by then is treated as failed for the rest of
// the page load.
// governs: B-bf743fc8
export const LOAD_TIMEOUT_MS = 10_000;

// governs: B-bf743fc8
export const UNAVAILABLE_NOTE = "Formatting unavailable — showing plain text.";

// What DOMPurify is told on every call, on top of its own defaults (which
// already drop <script> and every on* attribute). ALLOWED_URI_REGEXP limits
// every URI-bearing attribute, href included, to http, https, mailto and the
// app's own #/ routes, so javascript: and data: never survive.
// governs: B-bf743fc8
export const SANITIZE_CONFIG = Object.freeze({
  FORBID_TAGS: ["script", "style", "iframe", "object", "embed", "form"],
  FORBID_ATTR: ["style"],
  ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|#\/)/i,
});

// One page load's worth of state: the shared promises, and what they settled
// to. `libraries` is null until marked and DOMPurify are both ready.
// governs: B-bf743fc8
let state = { status: "idle", libraries: null, promise: null, mermaid: null };

// For tests: forget every load, as a page reload would.
// governs: none
export function resetFormatting() {
  state = { status: "idle", libraries: null, promise: null, mermaid: null };
}

// governs: none
export function formattingStatus() {
  return state.status;
}

// governs: none
export function formattingLibraries() {
  return state.libraries;
}

/**
 * Add one pinned library's <script> with its integrity hash, and resolve to
 * the global it defines. Rejects on a network failure, an SRI mismatch (the
 * browser fires `error` without running the file), or a script that ran but
 * defined nothing.
 */
// governs: B-bf743fc8
export function loadScript(doc, library) {
  const view = doc.defaultView || globalThis;
  if (view[library.global]) return Promise.resolve(view[library.global]);
  return new Promise((resolve, reject) => {
    const script = doc.createElement("script");
    script.src = library.url;
    script.integrity = library.integrity;
    script.crossOrigin = "anonymous";
    script.referrerPolicy = "no-referrer";
    script.addEventListener("load", () => {
      if (view[library.global]) resolve(view[library.global]);
      else reject(new Error(`${library.url} loaded but defined no ${library.global}`));
    });
    script.addEventListener("error", () => reject(new Error(`${library.url} failed to load`)));
    doc.head.appendChild(script);
  });
}

// governs: B-bf743fc8
function withTimeout(promise, timeoutMs, setTimer) {
  return new Promise((resolve, reject) => {
    const timer = setTimer(() => reject(new Error(`not loaded within ${timeoutMs} ms`)), timeoutMs);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); },
    );
  });
}

// The renderer every field goes through: a Marked instance whose fenced code
// is ours (a mermaid fence becomes a figure, any other fence plain pre/code
// with no highlighting), a sanitize() that applies SANITIZE_CONFIG, and a
// hook that sends external links to a new tab.
// governs: B-bf743fc8
export function prepareLibraries(markedGlobal, DOMPurify) {
  const marked = new markedGlobal.Marked({ gfm: true, renderer: { code: codeBlock } });
  DOMPurify.addHook("afterSanitizeAttributes", (node) => {
    if (node.tagName !== "A") return;
    const href = node.getAttribute("href") || "";
    if (/^(?:https?:|mailto:)/i.test(href)) {
      node.setAttribute("target", "_blank");
      node.setAttribute("rel", "noopener noreferrer");
    }
  });
  return {
    marked,
    sanitize: (html) => DOMPurify.sanitize(html, SANITIZE_CONFIG),
  };
}

// A mermaid fence keeps its source, escaped, inside the figure: that is what
// shows until the diagram draws, what shows if it never can, and what a
// theme toggle redraws from.
// governs: B-bf743fc8
export function codeBlock({ text, lang }) {
  const source = escapeHtml(text);
  if ((lang || "").trim() === "mermaid") {
    return `<figure class="diagram"><pre><code class="language-mermaid">${source}</code></pre></figure>`;
  }
  return `<pre><code>${source}</code></pre>\n`;
}

/**
 * Load marked and DOMPurify once per page load. Resolves to the prepared
 * libraries, or to null ("unavailable") on any failure or after the
 * timeout; never rejects, and never retries until the page reloads.
 */
// governs: B-bf743fc8
export function loadFormatting({
  doc = globalThis.document, timeoutMs = LOAD_TIMEOUT_MS, load = loadScript, setTimer = setTimeout,
} = {}) {
  if (state.promise) return state.promise;
  state.status = "loading";
  const both = Promise.all([load(doc, LIBRARIES.marked), load(doc, LIBRARIES.dompurify)]);
  state.promise = withTimeout(both, timeoutMs, setTimer).then(
    ([markedGlobal, DOMPurify]) => {
      state.libraries = prepareLibraries(markedGlobal, DOMPurify);
      state.status = "ready";
      return state.libraries;
    },
    (error) => {
      state.status = "unavailable";
      state.libraries = null;
      // Loud in the console, quiet on the screen: the note says the rest.
      (globalThis.console || { warn() {} }).warn(`gdd-app: formatting unavailable: ${error.message}`);
      return null;
    },
  );
  return state.promise;
}

/**
 * Load mermaid once per page load, only after marked and DOMPurify are
 * ready — mermaid never draws over text that was not sanitized. Resolves to
 * the mermaid global or null.
 */
// governs: B-bf743fc8
export function loadDiagrams({
  doc = globalThis.document, timeoutMs = LOAD_TIMEOUT_MS, load = loadScript, setTimer = setTimeout,
} = {}) {
  if (state.status !== "ready") return Promise.resolve(null);
  if (state.mermaid) return state.mermaid;
  state.mermaid = withTimeout(load(doc, LIBRARIES.mermaid), timeoutMs, setTimer).then(
    (mermaid) => mermaid,
    (error) => {
      (globalThis.console || { warn() {} }).warn(`gdd-app: diagrams unavailable: ${error.message}`);
      return null;
    },
  );
  return state.mermaid;
}

// Whether marked's own block lexing of a field found a fenced code block
// anywhere — at the top level, or nested in a blockquote, a list item or any
// other container — so an inline field is block-parsed exactly when there is
// a fence to draw, by the parser's reading rather than a guess at its syntax.
// governs: B-bf743fc8
export function hasFencedBlock(tokens) {
  for (const token of tokens || []) {
    if (token.type === "code" && token.codeBlockStyle !== "indented") return true;
    if (hasFencedBlock(token.tokens) || hasFencedBlock(token.items)) return true;
  }
  return false;
}

// Today's rendering, kept exactly: escaped paragraphs split on blank lines.
// governs: B-bf743fc8
export function plainParagraphs(text) {
  return String(text).split(/\n{2,}/).map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`).join("");
}

/**
 * One field's text as sanitized HTML. Block mode is full GFM; inline mode is
 * marked.parseInline, so a one-line statement gains no wrapping paragraph —
 * unless it holds a fenced block, which only block parsing can draw.
 * Without libraries, or if marked throws on this field, the field renders as
 * it did before formatting existed.
 */
// governs: B-bf743fc8
export function renderMarkdown(text, { inline = false, libraries = formattingLibraries() } = {}) {
  const source = text == null ? "" : String(text);
  const plain = () => (inline ? escapeHtml(source) : plainParagraphs(source));
  if (!libraries) return plain();
  try {
    const block = !inline || hasFencedBlock(libraries.marked.lexer(source));
    const html = block ? libraries.marked.parse(source) : libraries.marked.parseInline(source);
    return libraries.sanitize(html);
  } catch (error) {
    (globalThis.console || { warn() {} }).warn(`gdd-app: a field fell back to plain text: ${error.message}`);
    return plain();
  }
}

// The one line a screen carries when the libraries could not load.
// governs: B-bf743fc8
export function formattingNote(status = formattingStatus()) {
  return status === "unavailable" ? `<p class="formatting-note">${escapeHtml(UNAVAILABLE_NOTE)}</p>` : "";
}

// governs: none
let diagramCount = 0;

// What mermaid is told before every draw. Labels are SVG text rather than
// HTML (htmlLabels false), so markup in a diagram's source — a styled span —
// is never rendered as an element. `secure` lists the keys a diagram's own
// %%{init}%% directive may not override, so its source cannot switch off
// strict mode, re-enable HTML labels, or pick a theme other than the app's.
// governs: B-bf743fc8
export function mermaidConfig(dark) {
  return {
    startOnLoad: false,
    securityLevel: "strict",
    theme: dark ? "dark" : "default",
    htmlLabels: false,
    flowchart: { htmlLabels: false },
    secure: ["secure", "securityLevel", "startOnLoad", "maxTextSize", "theme", "themeVariables", "themeCSS", "darkMode", "fontFamily", "htmlLabels", "flowchart"],
  };
}

// Anything in the drawn SVG that is not SVG — HTML inside a foreignObject —
// keeps no style attribute, whatever the diagram type does with labels.
// governs: B-bf743fc8
function stripHtmlStyles(figure) {
  for (const element of figure.querySelectorAll("foreignObject *")) element.removeAttribute("style");
}

// governs: B-bf743fc8
function showSource(figure, source, message) {
  figure.innerHTML = `<pre><code class="language-mermaid">${escapeHtml(source)}</code></pre>`
    + `<p class="diagram-error">${escapeHtml(message)}</p>`;
}

/**
 * Draw every figure.diagram under `root` with mermaid, in the theme given.
 * Called after a screen's HTML is in the DOM and again on a theme toggle; the
 * first call keeps each figure's source on data-source so a redraw starts
 * from the source, not from the last SVG. A figure that fails to parse shows
 * its source and mermaid's message; the others still draw.
 */
// governs: B-bf743fc8
export async function drawDiagrams(root, { dark = false, doc = globalThis.document, loadMermaid = loadDiagrams } = {}) {
  const figures = [...root.querySelectorAll("figure.diagram")];
  if (!figures.length) return;
  for (const figure of figures) {
    if (figure.dataset.source == null) {
      const code = figure.querySelector("code");
      figure.dataset.source = code ? code.textContent : "";
    }
  }
  const mermaid = await loadMermaid({ doc });
  if (!mermaid) {
    for (const figure of figures) showSource(figure, figure.dataset.source, "Diagram renderer unavailable — showing the source.");
    return;
  }
  mermaid.initialize(mermaidConfig(dark));
  for (const figure of figures) {
    const id = `gdd-diagram-${++diagramCount}`;
    try {
      const { svg } = await mermaid.render(id, figure.dataset.source);
      figure.innerHTML = svg;
      stripHtmlStyles(figure);
      figure.dataset.drawn = "true";
    } catch (error) {
      showSource(figure, figure.dataset.source, (error && error.message) || String(error));
      figure.dataset.drawn = "false";
      // mermaid leaves its own error graphic in <body> under d<id>.
      const stray = doc && doc.getElementById ? doc.getElementById(`d${id}`) : null;
      if (stray) stray.remove();
    }
  }
}
