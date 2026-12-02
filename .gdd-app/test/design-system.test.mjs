// Process designer: Rodney Willis
// Verifies the Whisper-Cool Obsidian Dark and Soft Paper Light design token
// contract, Krub/Inter + JetBrains Mono typography, control geometry, and
// preserved CSS behaviors in .gdd-app/client/app.css.
import "../../.gdd-controller/validators/fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const APP_CSS_PATH = fileURLToPath(new URL("../client/app.css", import.meta.url));
const APP_CSS = readFileSync(APP_CSS_PATH, "utf8");
const STRIPPED_CSS = APP_CSS.replace(/\/\*[\s\S]*?\*\//g, "");

function extractBlock(css, selectorPattern) {
  const match = selectorPattern.exec(css);
  assert.ok(match, `Expected CSS block matching ${selectorPattern}`);
  let depth = 0;
  let start = -1;
  for (let i = match.index + match[0].length - 1; i < css.length; i += 1) {
    if (css[i] === "{") {
      if (depth === 0) start = i + 1;
      depth += 1;
    } else if (css[i] === "}") {
      depth -= 1;
      if (depth === 0) return css.slice(start, i);
    }
  }
  assert.fail(`Unclosed CSS block for ${selectorPattern}`);
}

function parseDeclarations(block) {
  const decls = new Map();
  for (const part of block.split(";")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const colon = trimmed.indexOf(":");
    if (colon === -1) continue;
    const prop = trimmed.slice(0, colon).trim().toLowerCase();
    const value = trimmed.slice(colon + 1).trim().replace(/\s+/g, " ");
    decls.set(prop, value);
  }
  return decls;
}

const LIGHT_TOKENS = {
  "--bg": "#f6f7f9",
  "--bg-subtle": "#eceef2",
  "--surface": "#ffffff",
  "--raised": "#f2f4f7",
  "--surface-hover": "#f2f4f7",
  "--code-bg": "#eff1f5",
  "--text": "#101218",
  "--text-soft": "#2d313b",
  "--muted": "#5c6270",
  "--faint": "#848b9b",
  "--border": "#dde1e8",
  "--border-strong": "#c5cbd6",
  "--primary": "#2f71e3",
  "--primary-hover": "#245ec4",
  "--on-primary": "#ffffff",
  "--accent": "#2563eb",
  "--info": "#2563eb",
  "--ok": "#15803d",
  "--success": "#15803d",
  "--warn": "#b45309",
  "--warning": "#b45309",
  "--bad": "#dc2626",
  "--danger": "#dc2626",
  "--human": "#6d28d9",
  "--held-bg": "rgba(180, 83, 9, 0.09)",
  "--void-bg": "rgba(109, 40, 217, 0.09)",
  "--void-fg": "#6d28d9",
};

const DARK_TOKENS = {
  "--bg": "#07080a",
  "--bg-subtle": "#101116",
  "--surface": "#14161d",
  "--raised": "#1b1e26",
  "--surface-hover": "#1b1e26",
  "--code-bg": "#0f1115",
  "--text": "#ffffff",
  "--text-soft": "#e3e5eb",
  "--muted": "#9296a1",
  "--faint": "#6c717d",
  "--border": "#22252f",
  "--border-strong": "#313543",
  "--primary": "#2f71e3",
  "--primary-hover": "#3b7ef0",
  "--on-primary": "#ffffff",
  "--accent": "#508ef6",
  "--info": "#508ef6",
  "--ok": "#45d483",
  "--success": "#45d483",
  "--warn": "#f5a623",
  "--warning": "#f5a623",
  "--bad": "#f87171",
  "--danger": "#f87171",
  "--human": "#a78bfa",
  "--held-bg": "rgba(245, 166, 35, 0.11)",
  "--void-bg": "rgba(167, 139, 250, 0.12)",
  "--void-fg": "#c4b5fd",
};

const COLOR_ALIASES = {
  "--color-status-info": "var(--info)",
  "--color-status-success": "var(--ok)",
  "--color-warning": "var(--warn)",
  "--color-caution": "var(--bad)",
  "--color-human": "var(--human)",
  "--color-neutral-400": "var(--faint)",
  "--color-neutral-500": "var(--muted)",
  "--color-neutral-300": "var(--border-strong)",
  "--color-bg": "var(--bg)",
  "--color-surface": "var(--surface)",
  "--color-text": "var(--text)",
  "--color-divider": "var(--border)",
  "--color-accent": "var(--accent)",
};

// verifies: B-5b41d66f
test("app.css defines the complete Soft Paper Light token set and status aliases on :root", () => {
  const rootDecls = parseDeclarations(extractBlock(STRIPPED_CSS, /(?:^|\n)\s*:root\s*\{/));
  for (const [token, expected] of Object.entries(LIGHT_TOKENS)) {
    assert.equal(rootDecls.get(token)?.toLowerCase(), expected, `light ${token}`);
  }
  for (const [alias, expected] of Object.entries(COLOR_ALIASES)) {
    assert.equal(rootDecls.get(alias), expected, `alias ${alias}`);
  }
  const lightDecls = parseDeclarations(extractBlock(STRIPPED_CSS, /:root\[data-theme="light"\]\s*\{/));
  assert.equal(lightDecls.get("color-scheme"), "light");
});

// verifies: B-5b41d66f
test("app.css defines the complete Whisper-Cool Obsidian Dark token set for explicit dark and OS dark mode", () => {
  const mediaBody = extractBlock(STRIPPED_CSS, /@media\s*\(\s*prefers-color-scheme:\s*dark\s*\)\s*\{/);
  const mediaRootDecls = parseDeclarations(extractBlock(mediaBody, /:root:not\(\[data-theme="light"\]\)\s*\{/));
  const darkDecls = parseDeclarations(extractBlock(STRIPPED_CSS, /:root\[data-theme="dark"\]\s*\{/));

  assert.equal(darkDecls.get("color-scheme"), "dark");
  for (const [token, expected] of Object.entries(DARK_TOKENS)) {
    assert.equal(mediaRootDecls.get(token)?.toLowerCase(), expected, `media dark ${token}`);
    assert.equal(darkDecls.get(token)?.toLowerCase(), expected, `data-theme=dark ${token}`);
  }

  for (const legacyHex of ["#4a46d8", "#0b0e14", "#f4f6f9", "#8c8cf8"]) {
    assert.equal(STRIPPED_CSS.toLowerCase().includes(legacyHex), false, `legacy token ${legacyHex} removed`);
  }
});

// verifies: B-5b41d66f
test("app.css declares Krub/Inter sans, JetBrains Mono monospace, heading tracking, prose rhythm, and tabular numerals", () => {
  const rootDecls = parseDeclarations(extractBlock(STRIPPED_CSS, /(?:^|\n)\s*:root\s*\{/));
  assert.equal(
    rootDecls.get("--font-sans"),
    `"Krub", "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`
  );
  assert.equal(
    rootDecls.get("--font-mono"),
    `"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`
  );

  const bodyDecls = parseDeclarations(extractBlock(STRIPPED_CSS, /(?:^|\n)body\s*\{/));
  assert.equal(bodyDecls.get("font-family"), "var(--font-sans)");
  assert.equal(bodyDecls.get("line-height"), "1.66");
  assert.equal(bodyDecls.get("letter-spacing"), "0.01em");
  assert.equal(bodyDecls.get("color"), "var(--text-soft)");

  const h1Decls = parseDeclarations(extractBlock(STRIPPED_CSS, /(?:^|\n)h1\s*\{/));
  const h2Decls = parseDeclarations(extractBlock(STRIPPED_CSS, /(?:^|\n)h2\s*\{/));
  assert.equal(h1Decls.get("letter-spacing"), "0.005em");
  assert.equal(h1Decls.get("color"), "var(--text)");
  assert.equal(h2Decls.get("letter-spacing"), "0.005em");
  assert.equal(h2Decls.get("color"), "var(--text)");

  const ledeDecls = parseDeclarations(extractBlock(STRIPPED_CSS, /(?:^|\n)\.lede\s*\{/));
  assert.equal(ledeDecls.get("line-height"), "1.66");
  assert.equal(ledeDecls.get("letter-spacing"), "0.01em");
  assert.equal(ledeDecls.get("color"), "var(--text-soft)");

  const tabPanelPDecls = parseDeclarations(extractBlock(STRIPPED_CSS, /\.tab-panel p\s*\{/));
  assert.equal(tabPanelPDecls.get("line-height"), "1.66");
  assert.equal(tabPanelPDecls.get("letter-spacing"), "0.01em");
  assert.equal(tabPanelPDecls.get("color"), "var(--text-soft)");

  for (const [label, pattern] of [
    ["code", /(?:^|\n)code\s*\{/],
    ["pre", /(?:^|\n)pre\s*\{/],
    [".tbl .cell-num", /\.tbl \.cell-num\s*\{/],
    [".checkpoint .clock", /\.checkpoint \.clock\s*\{/],
    [".freshness", /\.freshness\s*\{/],
  ]) {
    const decls = parseDeclarations(extractBlock(STRIPPED_CSS, pattern));
    assert.equal(decls.get("font-family"), "var(--font-mono)", `${label} uses --font-mono`);
    assert.equal(decls.get("font-variant-numeric"), "tabular-nums", `${label} uses tabular-nums`);
  }
});

// verifies: B-5b41d66f, B-3d33f6c3, B-3bdd4d02, B-3bec4bbf
test("app.css enforces control geometry, primary button tokens, and preserves chevron and countdown rules", () => {
  for (const [label, pattern] of [
    [".card, .outcome", /\.card,\s*\.outcome\s*\{/],
    [".audit-goal", /\.audit-goal\s*\{/],
    [".track", /(?:^|\n)\.track\s*\{/],
  ]) {
    const decls = parseDeclarations(extractBlock(STRIPPED_CSS, pattern));
    assert.equal(decls.get("border-radius"), "10px", `${label} radius`);
    assert.equal(decls.get("border"), "1px solid var(--border)", `${label} border`);
    assert.ok(!decls.has("box-shadow") || decls.get("box-shadow") === "none", `${label} has no resting drop shadow`);
  }

  const primaryDecls = parseDeclarations(
    extractBlock(STRIPPED_CSS, /\.card button\.primary,\s*\.outcome button\.primary,\s*\.selbar button\.primary,\s*main \.actions button\.primary\s*\{/)
  );
  assert.equal(primaryDecls.get("background"), "var(--primary)");
  assert.equal(primaryDecls.get("border-color"), "var(--primary)");
  assert.equal(primaryDecls.get("color"), "var(--on-primary)");
  assert.match(STRIPPED_CSS, /button\.primary:hover[^{]*\{[^}]*background:\s*var\(--primary-hover\)/);

  for (const [label, pattern] of [
    [".status-chip", /(?:^|\n)\.status-chip\s*\{/],
    [".chip", /(?:^|\n)\.chip\s*\{/],
    [".filter-choice", /(?:^|\n)\.filter-choice\s*\{/],
    [".learn-toggle", /(?:^|\n)\.learn-toggle\s*\{/],
  ]) {
    const decls = parseDeclarations(extractBlock(STRIPPED_CSS, pattern));
    assert.equal(decls.get("border-radius"), "999px", `${label} pill radius`);
  }

  const chevDecls = parseDeclarations(extractBlock(STRIPPED_CSS, /(?:^|\n)\.sc-chevron\s*\{/));
  assert.equal(chevDecls.get("width"), "20px");
  assert.equal(chevDecls.get("height"), "20px");
  assert.match(STRIPPED_CSS, /\.sc-chevron\[aria-expanded="true"\]\s+svg\s*\{\s*transform:\s*rotate\(90deg\);?\s*\}/);
  // A chevron drawn inside a labelled toggle turns with that toggle's state.
  assert.match(STRIPPED_CSS, /\[aria-expanded="true"\]\s*>\s*\.sc-chevron\s+svg\s*\{\s*transform:\s*rotate\(90deg\);?\s*\}/);
  // No screen keeps a private chevron of its own.
  for (const retired of [/(?:^|[\s,}])\.chev[\s[{,:]/, /\.bm-chev\b/, /\.outcome-chevron\b/]) {
    assert.doesNotMatch(STRIPPED_CSS, retired);
  }

  assert.match(STRIPPED_CSS, /\.countdown\.tone-soon\s*\{\s*color:\s*var\(--color-warning\);?\s*\}/);
  assert.match(STRIPPED_CSS, /\.countdown\.tone-due\s*\{[^}]*color:\s*var\(--color-caution\)/);
  assert.match(STRIPPED_CSS, /\.release-chip,\s*\.running-chip\s*\{/);
});

// verifies: B-77b0fbf3
test("index.html preconnects to Google Fonts and loads Krub, Inter, and JetBrains Mono with display=swap before app.css", () => {
  const html = readFileSync(fileURLToPath(new URL("../client/index.html", import.meta.url)), "utf8");
  assert.match(html, /<link rel="preconnect" href="https:\/\/fonts\.googleapis\.com">/);
  assert.match(html, /<link rel="preconnect" href="https:\/\/fonts\.gstatic\.com" crossorigin>/);
  const fontLink = /<link rel="stylesheet" href="(https:\/\/fonts\.googleapis\.com\/css2\?[^"]+)">/.exec(html);
  assert.ok(fontLink, "Google Fonts stylesheet link present");
  const url = new URL(fontLink[1].replaceAll("&amp;", "&"));
  assert.deepEqual(url.searchParams.getAll("family"), [
    "Krub:wght@400;500;600;700",
    "Inter:wght@400;500;600;700",
    "JetBrains Mono:wght@400;500;600",
  ]);
  assert.equal(url.searchParams.get("display"), "swap");
  assert.ok(html.indexOf(fontLink[0]) < html.indexOf('href="/app.css"'), "font stylesheet precedes app.css");
  assert.match(html, /localStorage\.getItem\("gdd-theme"\)/, "pre-paint theme script preserved");
});

function resolveVars(value, tokens) {
  return value.replace(/var\((--[a-z0-9-]+)\)/g, (_, name) => {
    assert.ok(name in tokens, `token ${name} has a value in the token set`);
    return tokens[name];
  });
}

function backgroundOf(selectorPattern) {
  const decls = parseDeclarations(extractBlock(STRIPPED_CSS, selectorPattern));
  assert.ok(decls.has("background"), `${selectorPattern} sets a background`);
  return decls.get("background");
}

// verifies: B-5b41d66f
test("cost tone swatches and the behavior-outcome hover stay visually distinct in light and dark mode", () => {
  const tones = [0, 1, 2, 3, 4, 5].map((n) => backgroundOf(new RegExp(`(?:^|\\n)\\.tone-${n}\\s*\\{`)));
  const outcome = backgroundOf(/(?:^|\n)\.behavior-outcome\s*\{/);
  const outcomeHover = backgroundOf(/(?:^|\n)\.behavior-outcome:hover\s*\{/);
  for (const [mode, tokens] of [["light", LIGHT_TOKENS], ["dark", DARK_TOKENS]]) {
    const resolved = tones.map((value) => resolveVars(value, tokens));
    assert.equal(new Set(resolved).size, resolved.length, `${mode}: every cost tone resolves to its own colour: ${resolved.join(", ")}`);
    assert.notEqual(resolveVars(outcomeHover, tokens), resolveVars(outcome, tokens), `${mode}: behavior-outcome hover changes its background`);
  }
});
