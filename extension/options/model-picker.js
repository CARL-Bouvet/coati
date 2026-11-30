// Coati options page — the model chooser of the online service in use (lib/model-chooser.js):
// the service's catalog with its facts (docs/PROTOCOL.md `catalog`), plus any model the local
// program lists without them.

import { createModelChooser } from "../lib/model-chooser.js";
import { els } from "./dom-refs.js";

let chooser = null;

/**
 * Shows the chooser for the active online service.
 * @param {{ entries: object[], model?: string, account?: object, catalogHidden?: object }} state
 */
export function renderModelPicker({ entries, model, account, catalogHidden }) {
  chooser.update({ catalog: entries, current: model, account, catalogHidden });
}

/** Mounts the chooser once (options.js init); `pick(id)` saves the chosen model. */
export function wireModelPicker(pick) {
  // The field's own <label for="modelSearch"> names the search.
  chooser = createModelChooser({ onPick: pick, searchId: "modelSearch" });
  els.modelPicker.append(chooser.element);
}
