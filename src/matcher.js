// =============================================================================
// matcher.js — Dopasowywanie wariantów rozmiarowych
// =============================================================================

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Sprawdza, czy nazwa rozmiaru dostępnego w sklepie pasuje do pojedynczego zapytania.
 * Obsługuje dopasowanie dokładne (case-insensitive) oraz granice znaków
 * (np. 'L' pasuje do 'L', 'L/XL', 'L (40)', ale nie do 'XL').
 *
 * @param {string} availableSize
 * @param {string} targetSize
 * @returns {boolean}
 */
export function matchesSize(availableSize, targetSize) {
  if (!availableSize || !targetSize) return false;

  const normAvailable = availableSize.trim().toLowerCase();
  const normTarget = targetSize.trim().toLowerCase();

  if (!normTarget) return false;
  if (normAvailable === normTarget) return true;

  let escaped = escapeRegex(normTarget);
  escaped = escaped.replace(/\\\.|,/g, '[.,]');

  const regex = new RegExp(
    '(^|[^a-z0-9])' + escaped + '(?![a-z0-9]|(?:[.,]\\d)|(?:\\s+\\d+\\/\\d+))',
    'i'
  );
  return regex.test(normAvailable);
}

/**
 * Filtruje listę wariantów produktu względem zapytania rozmiarowego (np. "S/M" lub "S/M, L/XL").
 * Gdy zapytanie jest puste, zwraca wszystkie warianty.
 * Dla każdego celu z listy preferuje dokładne dopasowanie, a w razie braku — dopasowanie przez `matchesSize`.
 * Zwraca również listę zapytań, które nie dopasowały żadnego wariantu.
 *
 * @template T
 * @param {T[]} variants
 * @param {string} sizeQuery
 * @param {(variant: T) => string} getLabel
 * @returns {{ matched: T[], unmatchedTargets: string[] }}
 */
export function selectMatchingVariants(variants, sizeQuery, getLabel) {
  if (!sizeQuery || !sizeQuery.trim()) {
    return { matched: variants, unmatchedTargets: [] };
  }

  const targets = sizeQuery
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  if (targets.length === 0) {
    return { matched: variants, unmatchedTargets: [] };
  }

  const selected = new Set();
  const unmatchedTargets = [];

  for (const target of targets) {
    const normTarget = target.toLowerCase();
    const exact = variants.filter(
      (v) => (getLabel(v) || '').trim().toLowerCase() === normTarget
    );
    const matches =
      exact.length > 0
        ? exact
        : variants.filter((v) => matchesSize(getLabel(v) || '', target));

    if (matches.length === 0) {
      unmatchedTargets.push(target);
      continue;
    }

    for (const v of matches) {
      selected.add(v);
    }
  }

  return { matched: [...selected], unmatchedTargets };
}
