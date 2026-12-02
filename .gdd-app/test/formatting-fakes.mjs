// Process designer: Rodney Willis
// Put formatting.js into its ready or unavailable state with stand-in
// libraries, for the screen tests. Node runs each test file in its own
// process, so the state set here never leaks between files.
import "../../.gdd-controller/validators/fixture-temp.mjs";
import { LIBRARIES, loadFormatting, resetFormatting } from "../client/formatting.js";

// A marked stand-in whose output is recognisable: <md>…</md> for block
// parsing, <mi>…</mi> for inline, and a sanitizer that tags what it saw.
export async function useFakeFormatting() {
  resetFormatting();
  class Marked {
    parse(text) { return `<md>${text}</md>`; }
    parseInline(text) { return `<mi>${text}</mi>`; }
    lexer() { return []; }
  }
  const purify = { addHook() {}, sanitize: (html) => `[clean]${html}` };
  await loadFormatting({ doc: {}, load: async (doc, library) => (library === LIBRARIES.marked ? { Marked } : purify) });
}

export async function useUnavailableFormatting() {
  resetFormatting();
  const warn = console.warn;
  console.warn = () => {};
  try {
    await loadFormatting({ doc: {}, load: () => Promise.reject(new Error("offline")) });
  } finally {
    console.warn = warn;
  }
}

export { resetFormatting };
