// Coati options page — the model choice of a service the access block does not list (another
// OpenAI-compatible address, another program on this computer): lib/model-chooser.js over the
// service's catalog with its facts (docs/PROTOCOL.md `catalog`), plus any model the local program
// lists without them.

import { onlineChoice } from "../lib/model-choice.js";
import { createModelChoice } from "../lib/model-chooser.js";
import { els } from "./dom-refs.js";

let chooser = null;

/**
 * Shows the choice for the service in use.
 * @param {{ entries: object[], model?: string, account?: object, catalogHidden?: object }} state
 */
export function renderModelPicker({ entries, model, account, catalogHidden }) {
  const choice = onlineChoice(entries, { account, catalogHidden, current: model ?? null });
  chooser.update({ choice, selected: choice.checked });
}

/** Mounts the choice once (options.js init); `pick(id)` saves the chosen model. */
export function wireModelPicker(pick) {
  chooser = createModelChoice({ onPick: pick, prefix: "modelPicker" });
  els.modelPicker.append(chooser.element);
}
