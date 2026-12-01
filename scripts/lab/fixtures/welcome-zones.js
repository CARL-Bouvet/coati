// Coati state lab — welcome page zone map (A). Applied by static/lab-zones.js.
// The open step is the page's primary, closed ones are titles. #update shows the
// program block alone (A1), in the same place as step 1.
window.__COATI_LAB_ZONE_MAP__ = [
  { selector: ".welcome-hero", zone: "A0", name: "Présentation", rank: "tertiary" },
  { selector: ".welcome-step:nth-child(1)", zone: "A1", name: "Programme local", step: true },
  { selector: ".welcome-step:nth-child(1) .welcome-get", zone: "A1a", name: "Téléchargement", rank: "primary" },
  { selector: ".welcome-step:nth-child(1) .welcome-fold", zone: "A1b", name: "Aide aux avertissements", rank: "tertiary" },
  { selector: "#welcomeSandboxNote", zone: "A1c", name: "Note bac à sable", rank: "secondary" },
  { selector: ".welcome-step:nth-child(1) .welcome-status", zone: "A1d", name: "Ligne d'attente", rank: "secondary" },
  { selector: ".welcome-update-done", zone: "A1e", name: "Fin de la mise à jour", rank: "secondary" },
  // Step 2: the access block (lib/access-block.js), same codes as R2 in Settings.
  { selector: ".welcome-step:nth-child(2)", zone: "A2", name: "Accès au modèle", step: true },
  { selector: ".welcome-step:nth-child(2) .ax-menu", zone: "A2a", name: "Familles", rank: "secondary" },
  { selector: ".welcome-step:nth-child(2) .ax-fam:not([inert])", zone: "A2b", name: "Services de la famille", rank: "primary" },
  { selector: ".welcome-step:nth-child(2) .ax-panel .ax-conn", zone: "A2b1", name: "Connexion au service", rank: "secondary" },
  { selector: ".welcome-step:nth-child(2) .ax-panel .ax-choice", zone: "A2b2", name: "Choix du modèle", rank: "primary" },
  { selector: ".welcome-step:nth-child(3)", zone: "A3", name: "Première question", step: true },
  { selector: ".welcome-step:nth-child(4)", zone: "A4", name: "Thème", step: true },
];
