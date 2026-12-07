// =============================================================================
// scripts/test-mangastore.js — Ręczny test scrapera dla mangastore.pl
//
// Użycie:
//   node scripts/test-mangastore.js [URL]
//
// Przykład:
//   node scripts/test-mangastore.js https://mangastore.pl/gantz-01-oprawa-twarda-p-6775.html
// =============================================================================

import { scrapeStock } from '../src/scraper.js';

const url = process.argv[2] || 'https://mangastore.pl/gantz-01-oprawa-twarda-p-6775.html';

console.log(`\nTest scrapera dla: ${url}\n`);

const result = await scrapeStock(url);

console.log('\n--- Wynik ---');
console.log(`Ilość:    ${result.stock ?? 'nie znaleziono'}`);
console.log(`ogImage:  ${result.ogImage ?? 'brak'}`);
console.log(`Blocked:  ${result.blocked}`);
console.log(`Error:    ${result.error ?? 'brak'}`);
