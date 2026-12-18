/**
 * Petit journal circulaire en mémoire pour diagnostiquer les commandes
 * préfixées sans accéder aux logs Render. Aucune donnée sensible : ni contenu
 * brut, ni identifiant d'utilisateur.
 */

const MAX_EVENTS = 8;
const events = [];

export function recordPrefixDiagnostic(stage, details = {}) {
  events.push({
    at: new Date().toISOString(),
    stage: String(stage).slice(0, 40),
    ...details,
  });
  if (events.length > MAX_EVENTS) events.shift();
}

export function getPrefixDiagnostics() {
  return events.slice();
}
