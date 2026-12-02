// Process designer: Rodney Willis
import { lex } from './declarations.mjs';
import { registrationNames, closingToken, deferredFunctionIndex } from './registration-demand.mjs';
/** Only unreferenced helper bodies and established leaf-test callbacks are deferred.
 * Parameters and suite callbacks still run during registration. Preserve newlines
 * so masking a body cannot change declaration locations or load identities.
 */
// governs: B-08bf4e79
export function registrationLoadSource(text, declarations, registrationSites) {
  const names = registrationNames(declarations);
  const helpers = new Map(declarations.filter(decl => decl.kind === 'function' && decl.binds_complete)
    .map(decl => [decl.binds[0], decl]));
  const sources = new Map(declarations.map(decl => [decl, decl.analysisText ?? decl.text]));
  for (const decl of declarations) {
    const helper = helpers.get(decl.binds[0]) === decl;
    if (helper || (/^call (?:test|it)\b/.test(decl.name) && registrationSites(decl, names).length)) {
      sources.set(decl, maskedDeferredBody(decl, helper));
    }
  }
  if (!revealRegistrationHelpers(sources, helpers)) return text;
  const lines = text.split('\n');
  for (const [decl, source] of sources) {
    lines.splice(decl.start_line - 1, decl.end_line - decl.start_line + 1, ...source.split('\n'));
  }
  return lines.join('\n');
}

/** Follow visible helper references to a fixed point before checking module loads. */
// governs: B-08bf4e79
function revealRegistrationHelpers(sources, helpers) {
  // A visible reference may call or alias a helper during registration. Reveal
  // that body, then repeat so its dependencies cannot remain falsely deferred.
  let revealed;
  do {
    revealed = false;
    for (const [decl, source] of sources) {
      const refs = registrationHelperReferences(decl, source);
      if (!refs) return false;
      for (const name of refs) {
        const helper = helpers.get(name);
        if (!helper) continue;
        helpers.delete(name);
        sources.set(helper, helper.analysisText ?? helper.text);
        revealed = true;
      }
    }
  } while (revealed);
  return true;
}

/** A function's own declaration name is a binding, not an executable reference. */
// governs: B-08bf4e79
function registrationHelperReferences(decl, source) {
  const scanned = lex(source);
  if (!scanned.ok) return null;
  return scanned.idents.filter((token, index) => !(decl.kind === 'function'
    && token.name === decl.binds[0] && scanned.idents[index - 1]?.name === 'function'))
    .map(token => token.name);
}

// governs: B-08bf4e79
function maskedDeferredBody(decl, helper) {
  const source = decl.analysisText ?? decl.text;
  const scanned = lex(source);
  if (!scanned.ok) return source;
  const tokens = [...scanned.idents.map(token => ({ ...token, value: token.name })),
    ...scanned.puncts.map(token => ({ ...token, value: token.char })),
    ...scanned.strings.map(token => ({ ...token, literal: true }))].sort((a, b) => a.pos - b.pos);
  const index = deferredFunctionIndex(tokens, helper);
  if (index < 0) return source;
  const open = tokens[index].value === '=' ? index + 2
    : closingToken(tokens, tokens.findIndex((token, at) => at > index && token.value === '(')) + 1;
  if (tokens[open]?.value !== '{') return source;
  const close = closingToken(tokens, open);
  if (close < 0) return source;
  const start = tokens[open].pos + 1;
  const end = tokens[close].pos;
  return source.slice(0, start) + source.slice(start, end).replace(/[^\n]/g, ' ') + source.slice(end);
}

