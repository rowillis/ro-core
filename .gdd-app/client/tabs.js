// Process designer: Rodney Willis
// A pure tab bar: which panel is visible by default is plain markup (a
// missing `hidden` attribute), not client script, so the one thing that
// could be wrong — the wrong panel showing on first paint — is exactly what
// the render function is tested for. The click handler that toggles it in
// the browser has nothing left to get wrong once that is right.
import { escapeHtml } from "./render.js";

// governs: B-14d91126, B-5fad42dc
export function tabsScreen(tabs) {
  const buttons = tabs.map((tab, index) => `
    <button type="button" class="tab" data-tab="${escapeHtml(tab.id)}" role="tab" aria-selected="${index === 0}">${escapeHtml(tab.label)}</button>`).join("");
  const panels = tabs.map((tab, index) => `
    <div class="tab-panel" data-panel="${escapeHtml(tab.id)}"${index === 0 ? "" : " hidden"}>${tab.html}</div>`).join("");
  return `<div class="tabs" role="tablist">${buttons}</div>${panels}`;
}
