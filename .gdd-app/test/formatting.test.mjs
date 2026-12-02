// Process designer: Rodney Willis
// The rendering contract of formatting.js, run in Node with stand-in
// libraries: no browser, no network. What only a browser can show — the real
// marked, DOMPurify and mermaid drawing into a real DOM — is recorded as
// observation evidence against the running app.
import "../../.gdd-controller/validators/fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { repoKind } from "../../.gdd-controller/lib/bundle.mjs";
import {
  LIBRARIES, LOAD_TIMEOUT_MS, SANITIZE_CONFIG, UNAVAILABLE_NOTE, codeBlock, drawDiagrams, formattingLibraries, hasFencedBlock, mermaidConfig,
  formattingNote, formattingStatus, loadDiagrams, loadFormatting, loadScript, plainParagraphs, renderMarkdown,
  resetFormatting,
} from "../client/formatting.js";

const APP = fileURLToPath(new URL("..", import.meta.url));
const REPO = fileURLToPath(new URL("../..", import.meta.url));

// A marked stand-in: block parse wraps in <md>, inline in <mi>, and a
// ```lang fence goes through the renderer's code() the way marked does.
class FakeMarked {
  constructor(options) { this.options = options; }
  parse(text) {
    const fence = /^```(\S*)\n([\s\S]*?)\n```$/m.exec(text);
    if (fence) return this.options.renderer.code({ text: fence[2], lang: fence[1] });
    if (text === "throw") throw new Error("marked blew up");
    return `<md>${text}</md>`;
  }
  parseInline(text) { return `<mi>${text}</mi>`; }
  // Enough of marked's block lexing for renderMarkdown's fence question: a
  // fence becomes a code token, nested under whatever container holds it.
  lexer(text) {
    if (!/```|~~~/.test(text)) return [{ type: "paragraph", tokens: [{ type: "text" }] }];
    const code = { type: "code", codeBlockStyle: undefined };
    if (/^>/.test(text)) return [{ type: "blockquote", tokens: [code] }];
    if (/^- /.test(text)) return [{ type: "list", items: [{ type: "list_item", tokens: [code] }] }];
    return [code];
  }
}

function fakePurify() {
  const calls = [];
  const hooks = [];
  return {
    calls, hooks,
    addHook: (name, fn) => hooks.push({ name, fn }),
    sanitize: (html, config) => { calls.push({ html, config }); return `[clean]${html}`; },
  };
}

async function ready() {
  resetFormatting();
  const purify = fakePurify();
  const libraries = await loadFormatting({
    doc: {},
    load: async (doc, library) => (library === LIBRARIES.marked ? { Marked: FakeMarked } : purify),
  });
  return { libraries, purify };
}

// verifies: B-bf743fc8
test("block mode parses full markdown and inline mode parses without a wrapping paragraph, both sanitized", async () => {
  const { libraries, purify } = await ready();
  assert.equal(formattingStatus(), "ready");
  assert.equal(formattingLibraries(), libraries);
  assert.equal(renderMarkdown("# Title"), "[clean]<md># Title</md>");
  assert.equal(renderMarkdown("*a* statement", { inline: true }), "[clean]<mi>*a* statement</mi>");
  assert.equal(purify.calls.length, 2, "the sanitizer runs on every piece of marked output");
  for (const call of purify.calls) assert.equal(call.config, SANITIZE_CONFIG);
});

// verifies: B-bf743fc8
test("an inline field is block-parsed when marked's lexing finds a fence anywhere, including in a blockquote or list item", async () => {
  await ready();
  for (const text of ["> ```mermaid\n> flowchart LR\n```", "- ```mermaid\n  x\n  ```"]) {
    assert.match(renderMarkdown(text, { inline: true }), /^\[clean\]<md>/, text);
  }
  assert.match(renderMarkdown("a `code` span, not a fence", { inline: true }), /^\[clean\]<mi>/);
});

// verifies: B-bf743fc8
test("hasFencedBlock walks nested tokens and items, and ignores indented code", () => {
  const fence = { type: "code", codeBlockStyle: undefined };
  assert.equal(hasFencedBlock([fence]), true);
  assert.equal(hasFencedBlock([{ type: "blockquote", tokens: [{ type: "blockquote", tokens: [fence] }] }]), true);
  assert.equal(hasFencedBlock([{ type: "list", items: [{ type: "list_item", tokens: [{ type: "text" }, fence] }] }]), true);
  assert.equal(hasFencedBlock([{ type: "code", codeBlockStyle: "indented" }]), false);
  assert.equal(hasFencedBlock([{ type: "paragraph", tokens: [{ type: "codespan" }] }]), false);
  assert.equal(hasFencedBlock(undefined), false);
});

// verifies: B-bf743fc8
test("mermaid draws with HTML labels off, and a diagram's own init directive cannot override strict mode, labels or theme", () => {
  for (const dark of [false, true]) {
    const config = mermaidConfig(dark);
    assert.equal(config.theme, dark ? "dark" : "default");
    assert.equal(config.securityLevel, "strict");
    assert.equal(config.htmlLabels, false);
    assert.equal(config.flowchart.htmlLabels, false);
    for (const key of ["securityLevel", "theme", "themeVariables", "themeCSS", "htmlLabels", "flowchart", "secure"]) assert.ok(config.secure.includes(key), key);
  }
});

// verifies: B-bf743fc8
test("an inline field holding a fenced block is block-parsed so its mermaid fence can draw", async () => {
  await ready();
  const html = renderMarkdown("```mermaid\nflowchart LR\n  A-->B\n```", { inline: true });
  assert.match(html, /^\[clean\]<figure class="diagram"><pre><code class="language-mermaid">flowchart LR\n {2}A--&gt;B<\/code><\/pre><\/figure>$/);
});

// verifies: B-bf743fc8
test("a mermaid fence becomes a figure.diagram holding its escaped source; any other fence is plain pre code", () => {
  assert.equal(
    codeBlock({ text: "graph TD\n  A-->B<script>", lang: "mermaid" }),
    '<figure class="diagram"><pre><code class="language-mermaid">graph TD\n  A--&gt;B&lt;script&gt;</code></pre></figure>',
  );
  assert.equal(codeBlock({ text: "const a = 1 < 2;", lang: "js" }), "<pre><code>const a = 1 &lt; 2;</code></pre>\n");
  assert.equal(codeBlock({ text: "plain", lang: undefined }), "<pre><code>plain</code></pre>\n");
  assert.doesNotMatch(codeBlock({ text: "x", lang: "mermaidx" }), /figure/);
});

// verifies: B-bf743fc8
test("the sanitizer forbids script, style, iframe, object, embed, form and style attributes, and allows only http, https, mailto and #/ URLs", () => {
  assert.deepEqual([...SANITIZE_CONFIG.FORBID_TAGS].sort(), ["embed", "form", "iframe", "object", "script", "style"]);
  assert.deepEqual([...SANITIZE_CONFIG.FORBID_ATTR], ["style"]);
  const allowed = SANITIZE_CONFIG.ALLOWED_URI_REGEXP;
  for (const ok of ["https://example.com", "http://x", "mailto:a@b.c", "#/plan/x"]) assert.ok(allowed.test(ok), ok);
  for (const bad of ["javascript:alert(1)", "JavaScript:alert(1)", "data:text/html,x", "vbscript:x", "#top", "/api/goals"]) assert.ok(!allowed.test(bad), bad);
});

// verifies: B-bf743fc8
test("external links are sent to a new tab with noopener noreferrer; in-app routes are left to navigate in place", async () => {
  const { purify } = await ready();
  const hook = purify.hooks.find((h) => h.name === "afterSanitizeAttributes").fn;
  const anchor = (href) => {
    const attrs = new Map([["href", href]]);
    return { tagName: "A", attrs, getAttribute: (k) => attrs.get(k) ?? null, setAttribute: (k, v) => attrs.set(k, v) };
  };
  const external = anchor("https://example.com");
  hook(external);
  assert.equal(external.attrs.get("target"), "_blank");
  assert.equal(external.attrs.get("rel"), "noopener noreferrer");
  const internal = anchor("#/goal/GOAL-x");
  hook(internal);
  assert.equal(internal.attrs.has("target"), false);
});

// verifies: B-bf743fc8
test("with the libraries unavailable a field renders exactly as before: escaped paragraphs, or escaped inline text", async () => {
  resetFormatting();
  const settled = await loadFormatting({ doc: {}, load: () => Promise.reject(new Error("offline")) });
  assert.equal(settled, null);
  assert.equal(formattingStatus(), "unavailable");
  assert.equal(renderMarkdown("one <b>\n\ntwo"), "<p>one &lt;b&gt;</p><p>two</p>");
  assert.equal(renderMarkdown("a <i>x</i>", { inline: true }), "a &lt;i&gt;x&lt;/i&gt;");
  assert.equal(formattingNote(), `<p class="formatting-note">${UNAVAILABLE_NOTE}</p>`);
  assert.equal(await loadDiagrams({ doc: {}, load: () => assert.fail("mermaid must not load when marked did not") }), null);
});

// verifies: B-bf743fc8
test("one field marked throws on falls back to plain text alone", async () => {
  await ready();
  assert.equal(renderMarkdown("throw"), "<p>throw</p>");
  assert.equal(renderMarkdown("fine"), "[clean]<md>fine</md>");
});

// verifies: B-bf743fc8
test("the load is shared once per page load, times out at ten seconds, and is not retried", async () => {
  resetFormatting();
  let loads = 0;
  let timedAt = null;
  const options = {
    doc: {},
    load: () => { loads += 1; return new Promise(() => {}); },
    setTimer: (fn, ms) => { timedAt = ms; queueMicrotask(fn); return 0; },
  };
  const first = loadFormatting(options);
  assert.equal(loadFormatting(options), first);
  assert.equal(await first, null);
  assert.equal(timedAt, LOAD_TIMEOUT_MS);
  assert.equal(LOAD_TIMEOUT_MS, 10_000);
  assert.equal(await loadFormatting(options), null);
  assert.equal(loads, 2, "marked and DOMPurify were each requested once, and never again");
});

// verifies: B-bf743fc8
test("loadScript adds a script carrying the pinned URL, its integrity hash and crossorigin anonymous", async () => {
  const appended = [];
  const view = {};
  const script = () => {
    const listeners = {};
    return { listeners, addEventListener: (name, fn) => { listeners[name] = fn; } };
  };
  const doc = { defaultView: view, createElement: () => script(), head: { appendChild: (el) => appended.push(el) } };
  const loaded = loadScript(doc, LIBRARIES.dompurify);
  const [el] = appended;
  assert.equal(el.src, LIBRARIES.dompurify.url);
  assert.equal(el.integrity, LIBRARIES.dompurify.integrity);
  assert.equal(el.crossOrigin, "anonymous");
  view.DOMPurify = { ok: true };
  el.listeners.load();
  assert.deepEqual(await loaded, { ok: true });

  const failing = loadScript({ ...doc, defaultView: {} }, LIBRARIES.marked);
  appended.at(-1).listeners.error();
  await assert.rejects(failing, /failed to load/);
  const empty = loadScript({ ...doc, defaultView: {} }, LIBRARIES.marked);
  appended.at(-1).listeners.load();
  await assert.rejects(empty, /defined no marked/);
});

// A figure stand-in: enough of the DOM for drawDiagrams.
function fakeFigure(source) {
  return {
    dataset: {},
    innerHTML: "",
    querySelector: () => ({ textContent: source }),
    querySelectorAll: () => [],
  };
}

// verifies: B-bf743fc8
test("each figure draws with securityLevel strict in the current theme; a bad one shows its source and mermaid's message while the others draw", async () => {
  const good = fakeFigure("flowchart LR\n A-->B");
  const bad = fakeFigure("flowchart LR\n A-->");
  const other = fakeFigure("sequenceDiagram\n A->>B: hi");
  const root = { querySelectorAll: () => [good, bad, other] };
  const configs = [];
  const mermaid = {
    initialize: (config) => configs.push(config),
    render: async (id, source) => {
      if (source.endsWith("-->")) throw new Error("Parse error on line 2");
      return { svg: `<svg data-theme="${configs.at(-1).theme}">${id}</svg>` };
    },
  };
  await drawDiagrams(root, { dark: false, doc: { getElementById: () => null }, loadMermaid: async () => mermaid });
  assert.deepEqual(configs[0], mermaidConfig(false));
  assert.equal(configs[0].securityLevel, "strict");
  assert.equal(configs[0].startOnLoad, false);
  assert.equal(configs[0].theme, "default");
  assert.match(good.innerHTML, /^<svg data-theme="default">/);
  assert.match(other.innerHTML, /^<svg data-theme="default">/);
  assert.equal(bad.innerHTML, '<pre><code class="language-mermaid">flowchart LR\n A--&gt;</code></pre><p class="diagram-error">Parse error on line 2</p>');

  // A toggle redraws from the kept source, not from the SVG now in the figure.
  good.querySelector = () => assert.fail("a redraw must read data-source");
  await drawDiagrams(root, { dark: true, doc: { getElementById: () => null }, loadMermaid: async () => mermaid });
  assert.equal(configs[1].theme, "dark");
  assert.match(good.innerHTML, /^<svg data-theme="dark">/);
  assert.equal(good.dataset.source, "flowchart LR\n A-->B");
});

// verifies: B-bf743fc8
test("when mermaid cannot load every figure keeps its source with a note", async () => {
  const figure = fakeFigure("flowchart LR\n A-->B");
  await drawDiagrams({ querySelectorAll: () => [figure] }, { loadMermaid: async () => null });
  assert.match(figure.innerHTML, /^<pre><code class="language-mermaid">flowchart LR\n A--&gt;B<\/code><\/pre><p class="diagram-error">Diagram renderer unavailable/);
});

// verifies: B-bf743fc8
test("plainParagraphs is the screens' old prose(): escaped paragraphs split on blank lines", () => {
  assert.equal(plainParagraphs("a & b\n\n\nc\nd"), "<p>a &amp; b</p><p>c\nd</p>");
});

// verifies: B-bf743fc8
test("formatting.js holds exactly three jsdelivr URLs, each an exact version with a sha384 integrity hash", () => {
  const source = readFileSync(join(APP, "client/formatting.js"), "utf8");
  const urls = source.match(/https:\/\/cdn\.jsdelivr\.net\/[^"'\s]+/g);
  assert.equal(urls.length, 3);
  assert.deepEqual(Object.values(LIBRARIES).map((l) => l.url).sort(), [...urls].sort());
  for (const library of Object.values(LIBRARIES)) {
    assert.match(library.url, /^https:\/\/cdn\.jsdelivr\.net\/npm\/(?:marked|dompurify|mermaid)@\d+\.\d+\.\d+\/[\w./-]+\.js$/);
    assert.match(library.integrity, /^sha384-[A-Za-z0-9+/]{64}$/);
  }
});

function filesUnder(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

// verifies: B-bf743fc8
test("no other client file, and nothing under .gdd-app/lib or .gdd-app/bin, references the CDN", () => {
  const offenders = [...filesUnder(join(APP, "lib")), ...filesUnder(join(APP, "bin")), ...filesUnder(join(APP, "client"))]
    .filter((path) => !path.endsWith("formatting.js"))
    .filter((path) => /jsdelivr|unpkg|cdnjs/.test(readFileSync(path, "utf8")));
  assert.deepEqual(offenders, []);
});

// The root package.json is the process source's own; an adopter's belongs to its project, so it is judged only here.
// verifies: B-bf743fc8, B-6f653b9a
test("the process source's package.json has no dependency", { skip: repoKind(REPO).kind === "process_source" ? false : "package.json is judged only in the process source, and this checkout has no .gdd-source.json" }, () => {
  const pkg = JSON.parse(readFileSync(join(REPO, "package.json"), "utf8"));
  for (const key of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) assert.equal(pkg[key], undefined, key);
});
