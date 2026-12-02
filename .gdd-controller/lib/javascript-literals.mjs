// Process designer: Rodney Willis
// Shared lexical decoder; null means malformed or outside the accepted strict grammar.
// Legacy decoding remains explicit for narrowing existing non-strict source.
// governs: B-08bf4e79, B-18abff70
export function decodeLiteralBody(body, { legacy = false, template = false } = {}) {
  if (typeof body !== "string") return null;
  if (template) body = body.replace(/\r\n?/g, "\n");
  // governs: B-08bf4e79, B-18abff70
  const SINGLE = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", v: "\v" };
  let out = "";
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch !== "\\") {
      if (!template && (ch === "\r" || ch === "\n")) return null;
      out += ch; continue;
    }
    const next = body[i + 1];
    if (next === undefined) return null;
    if (next === "x") {
      const hex = body.slice(i + 2, i + 4);
      if (!/^[0-9a-fA-F]{2}$/.test(hex)) return null;
      out += String.fromCharCode(parseInt(hex, 16)); i += 3; continue;
    }
    if (next === "u") {
      if (body[i + 2] === "{") {
        const close = body.indexOf("}", i + 3);
        const hex = close < 0 ? "" : body.slice(i + 3, close);
        if (!/^[0-9a-fA-F]+$/.test(hex) || parseInt(hex, 16) > 0x10ffff) return null;
        out += String.fromCodePoint(parseInt(hex, 16)); i = close; continue;
      }
      const hex = body.slice(i + 2, i + 6);
      if (!/^[0-9a-fA-F]{4}$/.test(hex)) return null;
      out += String.fromCharCode(parseInt(hex, 16)); i += 5; continue;
    }
    if (!legacy && /[0-9]/.test(next)) {
      if (next !== "0" || /[0-9]/.test(body[i + 2] ?? "")) return null;
      out += "\0"; i++; continue;
    }
    const octal = /^(?:[0-3][0-7]{0,2}|[4-7][0-7]?)/.exec(body.slice(i + 1));
    if (octal) { out += String.fromCharCode(parseInt(octal[0], 8)); i += octal[0].length; continue; }
    if (next === "\r") { i += body[i + 2] === "\n" ? 2 : 1; continue; }
    if (next === "\n" || next === "\u2028" || next === "\u2029") { i += 1; continue; }
    out += Object.hasOwn(SINGLE, next) ? SINGLE[next] : next;
    i += 1;
  }
  return out;
}
