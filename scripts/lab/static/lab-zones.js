// Coati state lab — zone map applier and overlay (workflow-front, phase 2).
//
// The extension has no build step, so zone annotations (data-zone / data-rank /
// data-type) must never live in extension/ source: they would ship. Each page's
// map (scripts/lab/fixtures/<page>-zones.js, loaded just before this file) sets
// window.__COATI_LAB_ZONE_MAP__; this script applies it to the REAL markup on
// load and after every render, moving a code when its selector starts matching
// another element (an accordion step, the open family).
//
// Codes: one letter per screen (A welcome, R settings, P panel, M my prompts,
// D run log), then a number, then a letter per nesting level (R2b1). A block
// reused on several screens keeps the same suffix and the same name (A2 / R2).
// Nested codes are DOM descendants of their prefix (audit rule H2); one
// "primary" per parent (H4). `step: true`: primary while the accordion step is
// open, tertiary otherwise.
//
// `?zones=1` draws an outline and a "CODE · Name" label on every visible zone,
// in a layer outside <body> that never touches the page's own styles.
(function () {
  "use strict";

  var MAP = window.__COATI_LAB_ZONE_MAP__ || [];
  var COLORS = ["#D6336C", "#1971C2", "#2F9E44", "#E8590C"];
  var queued = false;
  var layer = null;

  function setAttr(el, name, value) {
    if (value && el.getAttribute(name) !== value) el.setAttribute(name, value);
  }

  function apply() {
    for (var i = 0; i < MAP.length; i++) {
      var z = MAP[i];
      var el = document.querySelector(z.selector);
      var stale = document.querySelectorAll('[data-zone="' + z.zone + '"]');
      for (var j = 0; j < stale.length; j++) {
        if (stale[j] === el) continue;
        stale[j].removeAttribute("data-zone");
        stale[j].removeAttribute("data-rank");
        stale[j].removeAttribute("data-type");
      }
      if (!el) continue;
      setAttr(el, "data-zone", z.zone);
      setAttr(el, "data-rank", z.step ? (el.getAttribute("data-state") === "current" ? "primary" : "tertiary") : z.rank);
      setAttr(el, "data-type", z.type);
    }
  }

  /** A2 -> 0, A2b -> 1, A2b1 -> 2. */
  function depth(code) {
    return (code.replace(/^[A-Z]\d+/, "").match(/[a-z]|\d+/g) || []).length;
  }

  function overlaps(a, b) {
    return a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height;
  }

  function draw() {
    queued = false;
    if (!layer) {
      layer = document.createElement("div");
      layer.id = "coati-lab-zones";
      layer.style.cssText = "position:absolute;left:0;top:0;width:0;height:0;pointer-events:none;z-index:2147483000;";
      document.documentElement.appendChild(layer);
    }
    layer.replaceChildren();
    var placed = [];
    var maxLeft = document.documentElement.scrollWidth;
    for (var i = 0; i < MAP.length; i++) {
      var z = MAP[i];
      var el = document.querySelector('[data-zone="' + z.zone + '"]');
      if (!el) continue;
      var r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      var color = COLORS[Math.min(depth(z.zone), COLORS.length - 1)];
      var left = r.left + scrollX;
      var top = r.top + scrollY;

      var box = document.createElement("div");
      box.style.cssText = "position:absolute;box-sizing:border-box;border:2px solid " + color + ";border-radius:3px;";
      box.style.left = left + "px";
      box.style.top = top + "px";
      box.style.width = r.width + "px";
      box.style.height = r.height + "px";
      layer.appendChild(box);

      var label = document.createElement("span");
      label.textContent = z.zone + " · " + z.name;
      label.style.cssText =
        "position:absolute;white-space:nowrap;font:600 11px/16px system-ui,sans-serif;color:#fff;background:" +
        color +
        ";padding:0 5px;border-radius:3px;box-shadow:0 1px 2px rgba(0,0,0,.35);";
      layer.appendChild(label);
      // On the box's top border, so a one-line zone keeps its text readable; pushed down
      // past labels already placed there (a nested zone often shares its parent's
      // corner), kept inside the page.
      var w = label.offsetWidth;
      var spot = { left: Math.max(0, Math.min(left + 4, maxLeft - w - 2)), top: Math.max(0, top - 9), width: w, height: 16 };
      for (var k = 0; k < placed.length; k++) {
        if (overlaps(spot, placed[k])) {
          spot.top = placed[k].top + placed[k].height + 1;
          k = -1;
        }
      }
      placed.push(spot);
      label.style.left = spot.left + "px";
      label.style.top = spot.top + "px";
    }
  }

  function update() {
    apply();
    if (!SHOW || queued) return;
    queued = true;
    requestAnimationFrame(function () {
      setTimeout(draw, 30);
    });
  }

  var SHOW = new URLSearchParams(location.search).get("zones") === "1";
  function start() {
    update();
    new MutationObserver(update).observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["hidden", "open", "inert", "data-state", "aria-expanded"],
    });
    if (SHOW) addEventListener("resize", update);
    if (SHOW) addEventListener("load", update);
  }
  if (document.body) start();
  else document.addEventListener("DOMContentLoaded", start);
})();
