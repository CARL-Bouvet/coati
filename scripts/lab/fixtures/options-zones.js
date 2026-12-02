// Coati state lab — Settings zone map (R). Applied by static/lab-zones.js.
// R2 holds the access block (same codes as A2 on the welcome page) plus the
// blocks only Settings has (R2c-R2h); R4 is the welcome page's theme menu (A4).
window.__COATI_LAB_ZONE_MAP__ = [
  { selector: ".page-head", zone: "R0", name: "Bandeau de titre", rank: "tertiary" },
  { selector: "#headerStatus", zone: "R0a", name: "Pastille d'état", rank: "secondary" },
  { selector: "#setup-program", zone: "R1", name: "Ligne du programme local", rank: "secondary" },
  { selector: "#setup-program .setup-update", zone: "R1a", name: "Mise à jour du programme", rank: "primary" },
  { selector: "#setup-program .status-ok:not(:empty)", zone: "R1b", name: "Programme à jour", rank: "secondary" },
  { selector: "#modelSection", zone: "R2", name: "Accès au modèle", rank: "primary" },
  { selector: "#accessMount .ax-menu", zone: "R2a", name: "Familles", rank: "secondary" },
  { selector: "#accessMount .ax-fam:not([inert])", zone: "R2b", name: "Services de la famille", rank: "primary" },
  { selector: "#accessMount .ax-panel .ax-conn", zone: "R2b1", name: "Connexion au service", rank: "secondary" },
  { selector: "#accessMount .ax-panel .ax-choice", zone: "R2b2", name: "Choix du modèle", rank: "primary" },
  { selector: "#currentModel", zone: "R2c", name: "Modèle actuel", rank: "secondary" },
  { selector: "#setupOllamaSpeedup", zone: "R2d", name: "Accélérer Ollama", rank: "tertiary" },
  { selector: "#servicesBlock", zone: "R2e", name: "Services configurés", rank: "secondary" },
  { selector: "#otherAddress", zone: "R2f", name: "Autre adresse", rank: "tertiary" },
  { selector: "#capBlock", zone: "R2g", name: "Plafond de dépense", rank: "tertiary" },
  { selector: "#modelField", zone: "R2h", name: "Choix du modèle (hors liste)", rank: "secondary" },
  { selector: "#devModeSection", zone: "R3", name: "Mode dev", rank: "secondary" },
  { selector: "#themeSection", zone: "R4", name: "Thème", rank: "tertiary" },
  { selector: "#shortcutSection", zone: "R5", name: "Raccourci clavier", rank: "tertiary" },
  { selector: "#sitesSection", zone: "R6", name: "Sites activés", rank: "secondary" },
  { selector: "#historySection", zone: "R7", name: "Historique", rank: "tertiary" },
  { selector: "#aboutSection", zone: "R8", name: "À propos", rank: "tertiary" },
  { selector: "#legacyPairing", zone: "R9", name: "Appairage manuel", rank: "tertiary" },
  { selector: "#sectionNav", zone: "R10", name: "Sommaire", rank: "tertiary" },
];
