#!/usr/bin/env bash
# Builds a "lab" copy of the real extension (zone overlay on every page + toggle)
# in .tmp/lab-extension/, to load unpacked. extension/ is never modified.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SRC="$ROOT/extension"
LAB_SRC="$ROOT/scripts/lab"
OUT="$ROOT/.tmp/lab-extension"

rm -rf "$OUT"
mkdir -p "$OUT"
cp -r "$SRC/." "$OUT/"
mkdir -p "$OUT/lab"

for page in welcome options panel prompts runlog; do
  cp "$LAB_SRC/fixtures/$page-zones.js" "$OUT/lab/$page-zones.js"
done

# Overlay: shown unless localStorage says otherwise (instead of ?zones=1), and
# driven by a corner toggle. Patched on the copy so the lab source stays as is.
OVERLAY="$OUT/lab/lab-zones.js"
cp "$LAB_SRC/static/lab-zones.js" "$OVERLAY"
grep -q 'var SHOW = new URLSearchParams' "$OVERLAY" || { echo "lab-zones.js: SHOW line not found" >&2; exit 1; }
sed -i \
  -e 's|^  var SHOW = new URLSearchParams.*$|  var KEY = "coati-lab-zones";\n  var SHOW = localStorage.getItem(KEY) !== "0";\n  function setShow(on) {\n    SHOW = on;\n    if (layer) layer.style.display = on ? "" : "none";\n    if (on) update();\n  }\n  addEventListener("coati-lab-zones-toggle", function () {\n    setShow(localStorage.getItem(KEY) !== "0");\n  });|' \
  -e 's|^    if (SHOW) addEventListener("resize", update);|    addEventListener("resize", update);|' \
  -e 's|^    if (SHOW) addEventListener("load", update);|    addEventListener("load", update);|' \
  "$OVERLAY"
cat >> "$OVERLAY" <<'JS'

(function () {
  "use strict";
  // Alt+Z or the corner button toggles the zones on every open Coati page (the
  // others follow through the storage event); hidden zones leave no button behind.
  var KEY = "coati-lab-zones";
  var btn;
  function shown() {
    return localStorage.getItem(KEY) !== "0";
  }
  function paint() {
    if (!btn) return;
    btn.textContent = "Zones (Alt+Z)";
    btn.style.display = shown() ? "" : "none";
  }
  function apply() {
    paint();
    window.dispatchEvent(new Event("coati-lab-zones-toggle"));
  }
  addEventListener("keydown", function (e) {
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.key.toLowerCase() !== "z") return;
    e.preventDefault();
    localStorage.setItem(KEY, shown() ? "0" : "1");
    apply();
  }, true);
  addEventListener("storage", function (e) {
    if (e.key === KEY) apply();
  });
  function mount() {
    btn = document.createElement("button");
    btn.type = "button";
    btn.id = "coati-lab-zones-toggle";
    btn.style.cssText =
      "position:fixed;right:6px;bottom:6px;z-index:2147483647;font:600 11px/16px system-ui,sans-serif;" +
      "padding:2px 8px;border-radius:3px;border:1px solid #666;background:#fff;color:#111;cursor:pointer;opacity:.85;";
    btn.addEventListener("click", function () {
      localStorage.setItem(KEY, "0");
      apply();
    });
    paint();
    document.documentElement.appendChild(btn);
  }
  if (document.body) mount();
  else document.addEventListener("DOMContentLoaded", mount);
})();
JS

# inject <html relative to the copy> <page> <path prefix to lab/>
inject() {
  local html="$1" page="$2" prefix="$3"
  local tags="  <script src=\"${prefix}lab/${page}-zones.js\"></script>\n  <script src=\"${prefix}lab/lab-zones.js\"></script>"
  grep -q '^</body>' "$OUT/$html" || { echo "$html: no </body>" >&2; exit 1; }
  sed -i "s|^</body>|${tags}\n</body>|" "$OUT/$html"
}
inject options.html          options  ""
inject panel/panel.html      panel    "../"
inject prompts/prompts.html  prompts  "../"
inject runlog/runlog.html    runlog   "../"
inject welcome/welcome.html  welcome  "../"

# Literal label (the real one is a locale key); key and the rest stay identical.
sed -i 's|"name": "__MSG_extName__"|"name": "Coati (labo)"|' "$OUT/manifest.json"
grep -q '"name": "Coati (labo)"' "$OUT/manifest.json" || { echo "manifest name not patched" >&2; exit 1; }

echo "$OUT"
