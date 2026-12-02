// Process designer: Rodney Willis
// A minimal document for the screen modules that build nodes rather than HTML
// strings — enough of createElement / append / classList / setAttribute /
// querySelectorAll / addEventListener to assert what a renderer produced.
//
// Hand-rolled rather than jsdom: S1 holds the app to no dependency outside the
// distribution, and the earlier screen tests each built their own throwaway
// fake. This is that fake, once, so a new screen test asserts against the same
// semantics the last one did.
import "../../.gdd-controller/validators/fixture-temp.mjs";

class FakeElement {
  constructor(tag, doc) {
    this.tagName = String(tag).toUpperCase();
    this.ownerDocument = doc;
    this.children = [];
    this.parentNode = null;
    this.attributes = new Map();
    this.listeners = new Map();
    this.style = new FakeStyle();
    this._text = "";
    this._html = "";
    this.classList = new FakeClassList(this);
    this.rect = { top: 0, left: 0, bottom: 0, right: 0, width: 0, height: 0 };
  }

  get className() { return this.attributes.get("class") || ""; }
  set className(value) { this.attributes.set("class", String(value)); }

  get textContent() {
    if (this._text) return this._text;
    return this.children.map((child) => child.textContent).join("");
  }
  set textContent(value) { this._text = String(value); this.children = []; }

  get innerHTML() { return this._html; }
  set innerHTML(value) { this._html = String(value); this.children = []; }

  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
  removeAttribute(name) { this.attributes.delete(name); }
  hasAttribute(name) { return this.attributes.has(name); }

  append(...nodes) {
    for (const node of nodes) {
      node.parentNode = this;
      this.children.push(node);
    }
  }
  appendChild(node) { this.append(node); return node; }

  remove() {
    if (!this.parentNode) return;
    const index = this.parentNode.children.indexOf(this);
    if (index >= 0) this.parentNode.children.splice(index, 1);
    this.parentNode = null;
  }

  addEventListener(type, handler) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(handler);
  }
  removeEventListener(type, handler) {
    const list = this.listeners.get(type) || [];
    const index = list.indexOf(handler);
    if (index >= 0) list.splice(index, 1);
  }
  dispatch(type, event = {}) {
    for (const handler of [...(this.listeners.get(type) || [])]) handler(event);
  }

  /** Nearest self-or-ancestor matching a simple selector. */
  closest(selector) {
    let node = this;
    while (node) {
      if (matches(node, selector)) return node;
      node = node.parentNode;
    }
    return null;
  }

  querySelectorAll(selector) {
    const out = [];
    for (const child of this.children) {
      if (matches(child, selector)) out.push(child);
      out.push(...child.querySelectorAll(selector));
    }
    return out;
  }

  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }

  getBoundingClientRect() { return this.rect; }

  /** Every node in this subtree, for assertions that walk the whole tree. */
  all() {
    return this.children.flatMap((child) => [child, ...child.all()]);
  }
}

class FakeStyle {
  constructor() { this.props = new Map(); }
  setProperty(name, value) { this.props.set(name, String(value)); }
  getPropertyValue(name) { return this.props.get(name) || ""; }
  set left(value) { this.props.set("left", value); }
  get left() { return this.props.get("left") || ""; }
  set top(value) { this.props.set("top", value); }
  get top() { return this.props.get("top") || ""; }
}

class FakeClassList {
  constructor(el) { this.el = el; }
  get list() { return this.el.className.split(/\s+/).filter(Boolean); }
  add(...names) { this.el.className = [...new Set([...this.list, ...names])].join(" "); }
  remove(...names) { this.el.className = this.list.filter((n) => !names.includes(n)).join(" "); }
  contains(name) { return this.list.includes(name); }
  toString() { return this.el.className; }
}

/**
 * The selector forms this fake recognises: `.class`, `tag`, `[attr]`,
 * `[attr="value"]`, and a comma-separated list of those. Anything else throws
 * by name rather than quietly matching nothing — a test asserting against a
 * selector this cannot parse would otherwise pass for the wrong reason.
 */
function matches(node, selector) {
  for (const part of String(selector).split(",").map((s) => s.trim()).filter(Boolean)) {
    if (part.startsWith(".")) {
      if (node.classList.contains(part.slice(1))) return true;
      continue;
    }
    const attr = part.match(/^\[([a-z-]+)(?:="([^"]*)")?\]$/i);
    if (attr) {
      const [, name, value] = attr;
      if (node.hasAttribute(name) && (value === undefined || node.getAttribute(name) === value)) return true;
      continue;
    }
    if (/^[a-z][a-z0-9]*$/i.test(part)) {
      if (node.tagName === part.toUpperCase()) return true;
      continue;
    }
    throw new Error(`fake DOM cannot parse selector: ${part}`);
  }
  return false;
}

/** A document with `documentElement` and `body`, and nothing else pretended. */
export function fakeDocument({ innerHeight = 800 } = {}) {
  const doc = {
    createElement(tag) { return new FakeElement(tag, doc); },
    listeners: new Map(),
    addEventListener(type, handler, capture) {
      const key = `${type}:${capture ? "capture" : "bubble"}`;
      if (!doc.listeners.has(key)) doc.listeners.set(key, []);
      doc.listeners.get(key).push(handler);
    },
    removeEventListener(type, handler, capture) {
      const key = `${type}:${capture ? "capture" : "bubble"}`;
      const list = doc.listeners.get(key) || [];
      const index = list.indexOf(handler);
      if (index >= 0) list.splice(index, 1);
    },
    dispatch(type, event = {}, capture = true) {
      const key = `${type}:${capture ? "capture" : "bubble"}`;
      for (const handler of [...(doc.listeners.get(key) || [])]) handler(event);
    },
    defaultView: { innerHeight },
  };
  doc.documentElement = new FakeElement("html", doc);
  doc.body = new FakeElement("body", doc);
  doc.documentElement.append(doc.body);
  doc.querySelectorAll = (selector) => doc.documentElement.querySelectorAll(selector);
  doc.querySelector = (selector) => doc.documentElement.querySelector(selector);
  return doc;
}

/** A localStorage stand-in. `fail: true` throws on every call, as a blocked one does. */
export function fakeStorage({ fail = false, seed = {} } = {}) {
  const map = new Map(Object.entries(seed));
  return {
    getItem(key) { if (fail) throw new Error("storage disabled"); return map.has(key) ? map.get(key) : null; },
    setItem(key, value) { if (fail) throw new Error("storage disabled"); map.set(key, String(value)); },
    removeItem(key) { if (fail) throw new Error("storage disabled"); map.delete(key); },
    map,
  };
}

export { FakeElement };
