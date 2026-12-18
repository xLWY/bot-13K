/**
 * Résolution tolérante des noms de commandes préfixées.
 *
 * but : `!configticket` doit trouver `ticketconfig`, sans pour autant
 * exécuter une commande arbitraire sur une frappe ambiguë.
 */

/** Normalise un nom : minuscules, accents retirés, séparateurs ignorés. */
export function normalizeCommandToken(value) {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '');
}

function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;

  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  let current = new Array(b.length + 1);

  for (let i = 1; i <= a.length; i += 1) {
    current[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min(
        current[j - 1] + 1,
        previous[j] + 1,
        previous[j - 1] + cost,
      );
    }
    [previous, current] = [current, previous];
  }

  return previous[b.length];
}

/**
 * Similarité entre une saisie et un nom de commande (0 à 1).
 * Gère les fautes classiques et les blocs inversés (`configticket`).
 */
export function commandSimilarity(input, candidate) {
  const a = normalizeCommandToken(input);
  const b = normalizeCommandToken(candidate);
  if (!a || !b) return 0;
  if (a === b) return 1;

  // Mots composés inversés : ticket + config -> config + ticket.
  if (a.length === b.length) {
    for (let split = 1; split < b.length; split += 1) {
      if (a === b.slice(split) + b.slice(0, split)) return 0.99;
    }
  }

  const distance = levenshtein(a, b);
  return 1 - distance / Math.max(a.length, b.length);
}

/**
 * Trouve la commande la plus proche. Renvoie `null` si la saisie est trop
 * courte, trop éloignée, ou si deux commandes sont presque aussi proches.
 */
export function resolveCommandFuzzy(input, names) {
  const normalizedInput = normalizeCommandToken(input);
  if (normalizedInput.length < 4) return null;

  const minimum = normalizedInput.length <= 8 ? 0.82 : 0.78;
  let best = null;
  let bestScore = 0;
  let secondScore = 0;

  for (const name of names) {
    const score = commandSimilarity(normalizedInput, name);
    if (score > bestScore) {
      secondScore = bestScore;
      best = name;
      bestScore = score;
    } else if (score > secondScore) {
      secondScore = score;
    }
  }

  if (!best || bestScore < minimum) return null;
  if (bestScore - secondScore < 0.05) return null;
  return best;
}
