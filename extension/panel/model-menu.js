// The panel's model menu (zone P0c): the popover under the top bar, holding what the access block
// lists (lib/model-choice.js menuGroups()): Ollama's installed models and one fold per online
// service, each a lib/model-chooser.js choice. The fold that holds the model in use is open. A
// service whose list cannot be read says why, with the way to Settings. No innerHTML.
import { t } from "../lib/i18n-page.js";
import { createIcon } from "../lib/icons.js";
import { menuGroups } from "../lib/model-choice.js";
import { createModelChoice } from "../lib/model-chooser.js";

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function button(className, text) {
  const node = el("button", className, text);
  node.type = "button";
  return node;
}

/** Only the nodes that came or went are touched: a re-drawn node would lose the keyboard. */
function sync(parent, nodes) {
  for (const child of [...parent.children]) if (!nodes.includes(child)) child.remove();
  nodes.forEach((node, i) => {
    if (parent.children[i] !== node) parent.insertBefore(node, parent.children[i] ?? null);
  });
}

/**
 * @param {HTMLElement} root  the popover
 * @param {{ onPick: (pick: { provider: string, baseUrl?: string, model: string }) => void,
 *   onConnect: (target?: { provider: string, baseUrl?: string }) => void }} opts  `onConnect` « Connect a
 *   model »: Settings, at the service's row when it is named
 * @returns {{ update(reply: object|null, labelOf: (provider: string) => string): void,
 *   showOutdated(onUpdate: () => void): void, focusChecked(): void }}
 */
export function createModelMenu(root, { onPick, onConnect }) {
  const folds = new Map();
  // Folds the user opened or closed by hand (key -> open); else the one holding the model in use is open.
  const chosen = new Map();
  let groups = [];

  const add = button("c-link ax-link model-menu-add", t("model_list_add"));
  add.addEventListener("click", () => onConnect());
  const foot = el("div", "model-menu-foot");
  foot.append(add);

  /** « This service does not answer » and the way to its row in Settings. */
  function stateLine(fold) {
    const state = el("span", "ax-conn-state");
    fold.stateText = el("span");
    state.append(createIcon("alert", "ax-err"), fold.stateText);
    const connect = button("c-link ax-link", t("panel_open_settings"));
    connect.addEventListener("click", () => onConnect({ provider: fold.group.provider, baseUrl: fold.group.baseUrl }));
    const line = el("div", "ax-conn-line");
    line.append(state, connect);
    const wrap = el("div", "ax-conn");
    wrap.append(line);
    return wrap;
  }

  function create(group) {
    const fold = { group };
    const prefix = `mm-${group.key}`;
    fold.section = el("section", "model-menu-group");
    fold.toggle = button("ax-fold-toggle");
    fold.toggle.id = `${prefix}-toggle`;
    fold.section.setAttribute("aria-labelledby", fold.toggle.id);
    fold.body = el("div");
    fold.body.id = `${prefix}-body`;
    fold.toggle.setAttribute("aria-controls", fold.body.id);
    fold.name = el("span");
    fold.fact = el("span", "ax-fold-fact");
    const text = el("span", "ax-fold-text");
    text.append(fold.name, fold.fact);
    fold.toggle.append(text, createIcon("chevron-down", "ax-end"));
    fold.toggle.addEventListener("click", () => {
      chosen.set(group.key, fold.toggle.getAttribute("aria-expanded") !== "true");
      paint();
    });
    fold.choice = createModelChoice({
      prefix,
      compact: true,
      onPick: (model) => onPick({ provider: fold.group.provider, baseUrl: fold.group.baseUrl, model }),
    });
    fold.line = stateLine(fold);
    fold.body.append(fold.line, fold.choice.element);
    fold.section.append(fold.toggle, fold.body);
    return fold;
  }

  function paint() {
    const sections = groups.map((group) => {
      const fold = folds.get(group.key) ?? create(group);
      folds.set(group.key, fold);
      fold.group = group;
      const open = chosen.get(group.key) ?? (group.current || groups.length === 1);
      fold.name.textContent = group.name;
      const facts = group.line ? [] : [...(group.local ? [t("model_list_local")] : []), String(group.choice.models.length)];
      fold.fact.textContent = facts.join(" · "); // i18n-allow: separator
      fold.toggle.setAttribute("aria-expanded", String(open));
      fold.toggle.lastChild.replaceWith(createIcon(open ? "chevron-up" : "chevron-down", "ax-end"));
      fold.body.hidden = !open;
      fold.line.hidden = !group.line;
      fold.choice.element.hidden = Boolean(group.line);
      if (group.line) fold.stateText.textContent = t(group.line);
      else fold.choice.update({ choice: group.choice, local: group.local, selected: group.selected });
      return fold.section;
    });
    for (const key of folds.keys()) if (!groups.some((group) => group.key === key)) folds.delete(key);
    sync(root, [...sections, foot]);
  }

  return {
    update(reply, labelOf) {
      groups = menuGroups(reply, labelOf);
      paint();
    },
    /** A program too old for `models.list`: why, and « Update ». */
    showOutdated(onUpdate) {
      const wrap = el("div", "ax-conn");
      const update = button("c-link ax-link", t("program_update"));
      update.addEventListener("click", onUpdate);
      wrap.append(el("p", "ax-conn-note", t("program_outdated")), update);
      root.replaceChildren(wrap);
    },
    /** The model in use takes the keyboard; else the first fold. */
    focusChecked() {
      const shown = (node) => node.offsetParent !== null;
      ([...root.querySelectorAll(".ax-radio:checked")].find(shown) ?? [...root.querySelectorAll("button")].find(shown))?.focus();
    },
  };
}
