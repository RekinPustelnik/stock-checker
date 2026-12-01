// =============================================================================
// scripts/test-esotiq.js — Ręczny test scrapera dla esotiq.com
//
// Użycie:
//   node scripts/test-esotiq.js [URL] [ROZMIAR]
//
// Przykłady:
//   node scripts/test-esotiq.js https://esotiq.com/pl/pl/legginsy-wet-czarny-44131-99X
//   node scripts/test-esotiq.js https://esotiq.com/pl/pl/legginsy-wet-czarny-44131-99X "S/M"
//   node scripts/test-esotiq.js https://esotiq.com/pl/pl/legginsy-wet-czarny-44131-99X "S/M, L/XL"
// =============================================================================

import { scrapeStock } from '../src/scraper.js';

const url = process.argv[2] || 'https://esotiq.com/pl/pl/legginsy-wet-czarny-44131-99X';
const size = process.argv[3] || '';

console.log(`\nTest scrapera dla: ${url}`);
console.log(`Rozmiar:           ${size || '(wszystkie)'}\n`);

const result = await scrapeStock(url, { size });

console.log('\n--- Wynik ---');
console.log(
  `Rozmiary: ${
    result.items?.length > 0
      ? result.items.map((i) => `${i.size} - ${i.stock}`).join('; ')
      : 'brak'
  }`
);
console.log(`Suma:     ${result.stock ?? 'nie znaleziono'}`);
console.log(`ogImage:  ${result.ogImage ?? 'brak'}`);
console.log(`Blocked:  ${result.blocked}`);
console.log(`Error:    ${result.error ?? 'brak'}`);
