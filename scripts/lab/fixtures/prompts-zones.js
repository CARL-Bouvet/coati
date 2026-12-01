// Coati state lab — My prompts zone map (M). Applied by static/lab-zones.js.
// M0 is the same title band as R0 and D0; M1 the same banner as P1 in the panel.
// M3b marks the first site case: every other one is built the same way.
window.__COATI_LAB_ZONE_MAP__ = [
  { selector: ".page-head", zone: "M0", name: "Bandeau de titre", rank: "tertiary" },
  { selector: "#connectionBanner", zone: "M1", name: "Bandeau de connexion", rank: "secondary" },
  { selector: "#allSitesNotice", zone: "M2", name: "Accès à tous les sites", rank: "secondary" },
  { selector: "#board", zone: "M3", name: "Cases des prompts", rank: "primary" },
  { selector: "#board .prompt-case--head", zone: "M3a", name: "Case « Sur tous les sites »", rank: "secondary" },
  { selector: "#board .prompt-case:not(.prompt-case--head)", zone: "M3b", name: "Case d'un site", rank: "primary" },
  { selector: "#board .prompt-editor", zone: "M3c", name: "Éditeur de prompt", rank: "secondary" },
];
