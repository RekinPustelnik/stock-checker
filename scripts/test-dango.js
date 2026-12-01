// =============================================================================
// scripts/test-dango.js — Ręczny test scrapera dla sklep-dango.pl
//
// Użycie:
//   node scripts/test-dango.js [URL]
//
// Przykład:
//   node scripts/test-dango.js https://sklep-dango.pl/milosc-na-dowoz-02-p-3644.html
// =============================================================================

import { scrapeStock } from '../src/scraper.js';

const url = process.argv[2] || 'https://sklep-dango.pl/milosc-na-dowoz-02-p-3644.html';

console.log(`\nTest scrapera dla: ${url}\n`);

const result = await scrapeStock(url);

console.log('\n--- Wynik ---');
console.log(`Ilość:    ${result.stock ?? 'nie znaleziono'}`);
console.log(`ogImage:  ${result.ogImage ?? 'brak'}`);
console.log(`Blocked:  ${result.blocked}`);
console.log(`Error:    ${result.error ?? 'brak'}`);
