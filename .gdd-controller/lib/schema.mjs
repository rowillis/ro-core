// Process designer: Rodney Willis
// Minimal JSON Schema (2020-12 subset) validator.
// Supports exactly the vocabulary used by .gdd-controller/schemas/*.json:
// type, const, enum, pattern, minLength, maxLength, minItems, maxItems, uniqueItems, minimum,
// required, properties, additionalProperties, items, $ref (#/$defs/*), format: date-time,
// not (the value must fail the subschema), allOf (every subschema holds) and
// oneOf (exactly one subschema holds).
// The schemas are the single shape authority; nothing re-implements them in code.
import { readJson } from "./core.mjs";
import { join } from "node:path";
import { readTimestamp } from "./timestamp.mjs";

// governs: none
const cache = new Map();

// governs: none
export function loadSchema(processRoot, name) {
  const key = `${processRoot}::${name}`;
  if (!cache.has(key)) cache.set(key, readJson(join(processRoot, "schemas", name)));
  return cache.get(key);
}

// governs: none
function typeOf(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (Number.isInteger(value)) return "integer";
  return typeof value;
}

// governs: none
function typeMatches(value, expected) {
  const actual = typeOf(value);
  if (expected === "number") return actual === "number" || actual === "integer";
  if (expected === "integer") return actual === "integer";
  return actual === expected;
}

// governs: none
function resolve(schema, root) {
  if (!schema || typeof schema !== "object" || !schema.$ref) return schema;
  const pointer = schema.$ref;
  if (!pointer.startsWith("#/")) return schema;
  let target = root;
  for (const segment of pointer.slice(2).split("/")) {
    target = target?.[segment.replace(/~1/g, "/").replace(/~0/g, "~")];
  }
  if (!target) return schema;
  return target;
}

// governs: B-6c2e91c1, B-beadb5aa, B-50bc42bb, B-afe7a66c, B-26dbc5fd
function check(value, schema, root, path, errors) {
  const node = resolve(schema, root);
  if (!node || typeof node !== "object") return;

  if ("const" in node && JSON.stringify(value) !== JSON.stringify(node.const)) {
    errors.push(`${path}: must equal ${JSON.stringify(node.const)}`);
    return;
  }
  if (node.enum && !node.enum.some((item) => JSON.stringify(item) === JSON.stringify(value))) {
    errors.push(`${path}: must be one of ${node.enum.map((item) => JSON.stringify(item)).join(", ")}`);
    return;
  }
  if (node.type) {
    const expected = Array.isArray(node.type) ? node.type : [node.type];
    if (!expected.some((item) => typeMatches(value, item))) {
      errors.push(`${path}: expected ${expected.join(" or ")}, got ${typeOf(value)}`);
      return;
    }
  }

  if (typeof value === "string") {
    if (node.pattern && !new RegExp(node.pattern).test(value)) errors.push(`${path}: does not match ${node.pattern}`);
    if (Number.isInteger(node.minLength) && value.length < node.minLength) errors.push(`${path}: shorter than ${node.minLength}`);
    if (Number.isInteger(node.maxLength) && value.length > node.maxLength) errors.push(`${path}: longer than ${node.maxLength}`);
    if (node.format === "date-time") {
      if (readTimestamp(value) === null) {
        errors.push(`${path}: not an RFC 3339 date-time`);
      }
    }
  }

  if (typeof value === "number" && Number.isFinite(node.minimum) && value < node.minimum) {
    errors.push(`${path}: less than ${node.minimum}`);
  }

  if (Array.isArray(value)) {
    if (Number.isInteger(node.minItems) && value.length < node.minItems) errors.push(`${path}: fewer than ${node.minItems} items`);
    if (Number.isInteger(node.maxItems) && value.length > node.maxItems) errors.push(`${path}: more than ${node.maxItems} items`);
    if (node.uniqueItems) {
      const seen = new Set(value.map((item) => JSON.stringify(item)));
      if (seen.size !== value.length) errors.push(`${path}: items must be unique`);
    }
    if (node.items) value.forEach((item, index) => check(item, node.items, root, `${path}[${index}]`, errors));
  }

  // `not`: the value must fail the subschema. Used for "not both" between two
  // optional properties, e.g. a behavior's `supports` and `plumbing`.
  if (node.not && typeof node.not === "object") {
    const inner = [];
    check(value, node.not, root, path, inner);
    if (!inner.length) errors.push(`${path}: must not match ${JSON.stringify(node.not)}`);
  }
  // `allOf`: the value must satisfy every subschema, so one object can carry
  // more than one "not both" pair.
  if (Array.isArray(node.allOf)) for (const sub of node.allOf) check(value, sub, root, path, errors);
  // `oneOf`: exactly one subschema holds, as for a ladder rung, which is
  // either the hosted shape or the local one. When none holds, the errors
  // of the branch that came closest are the ones reported.
  if (Array.isArray(node.oneOf)) {
    const results = node.oneOf.map((sub) => {
      const inner = [];
      check(value, sub, root, path, inner);
      return inner;
    });
    const matched = results.filter((inner) => !inner.length).length;
    if (matched > 1) errors.push(`${path}: matches more than one oneOf subschema`);
    if (matched === 0) {
      const closest = results.reduce((best, inner) => (inner.length < best.length ? inner : best));
      errors.push(`${path}: matches no oneOf subschema`, ...closest);
    }
  }

  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const key of node.required || []) {
      if (!Object.hasOwn(value, key)) errors.push(`${path}: missing required property '${key}'`);
    }
    if (Number.isInteger(node.minProperties) && Object.keys(value).length < node.minProperties) {
      errors.push(`${path}: fewer than ${node.minProperties} properties`);
    }
    const properties = node.properties || {};
    for (const [key, entry] of Object.entries(value)) {
      if (Object.hasOwn(properties, key)) {
        check(entry, properties[key], root, `${path}.${key}`, errors);
      } else if (node.additionalProperties === false) {
        errors.push(`${path}: unexpected property '${key}'`);
      } else if (node.additionalProperties && typeof node.additionalProperties === "object") {
        check(entry, node.additionalProperties, root, `${path}.${key}`, errors);
      }
    }
  }
}

/** Returns an array of human-readable errors; empty means valid. */
// governs: none
export function validate(value, schema, label = "$") {
  const errors = [];
  check(value, schema, schema, label, errors);
  return errors;
}

// governs: none
export function validateAgainst(processRoot, name, value, label) {
  return validate(value, loadSchema(processRoot, name), label);
}
