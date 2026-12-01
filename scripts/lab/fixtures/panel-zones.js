// Coati state lab — side panel zone map (P). Applied by static/lab-zones.js.
// P0a is the same status pill as R0a in Settings; P1 the same banner as M1 in
// My prompts. The textarea itself is not a zone: a form field has no child
// node, so the audit would read it as an empty box.
window.__COATI_LAB_ZONE_MAP__ = [
  { selector: ".topbar", zone: "P0", name: "Barre du haut", rank: "tertiary" },
  { selector: "#status", zone: "P0a", name: "Pastille d'état", rank: "secondary" },
  { selector: "#modelPill", zone: "P0b", name: "Pastille du modèle", rank: "secondary" },
  { selector: "#modelMenu", zone: "P0c", name: "Menu des modèles", rank: "secondary" },
  { selector: "#connectionBanner", zone: "P1", name: "Bandeau de connexion", rank: "secondary" },
  { selector: "#siteCard", zone: "P2", name: "Carte du site", rank: "secondary" },
  { selector: "#siteCard .site-card-head", zone: "P2a", name: "Lecture de la page", rank: "secondary" },
  { selector: "#siteCard .site-card-actions", zone: "P2b", name: "Suggestions", rank: "primary" },
  { selector: "#firstRun", zone: "P3", name: "Premiers pas", rank: "secondary" },
  { selector: "#neverConnected", zone: "P4", name: "Aucun modèle connecté", rank: "secondary" },
  { selector: ".thread-bar", zone: "P5", name: "Barre de conversation", rank: "tertiary" },
  { selector: "#messages", zone: "P6", name: "Conversation", rank: "primary" },
  { selector: ".composer", zone: "P7", name: "Zone de saisie", rank: "secondary" },
  { selector: ".composer .composer-field", zone: "P7a", name: "Champ de saisie", rank: "primary" },
  { selector: ".composer .composer-actions", zone: "P7b", name: "Envoi", rank: "secondary" },
  { selector: "#buildInfo", zone: "P8", name: "Version", rank: "tertiary", type: "text" },
  { selector: ".tour-bubble", zone: "P9", name: "Visite guidée", rank: "secondary" },
  { selector: ".dev-mode-dialog", zone: "P10", name: "Fenêtre de confirmation", rank: "secondary" },
];
