// =============================================================================
// scripts/test-prestashop.js — Ręczny test scrapera dla sklepwaneko.pl / komiksiarnia.pl
//
// Użycie:
//   node scripts/test-prestashop.js [URL]
//
// Przykłady:
//   node scripts/test-prestashop.js
//   node scripts/test-prestashop.js "https://komiksiarnia.pl/index.php?id_product=22817&rewrite=witchblade-tom-1-2&controller=product"
// =============================================================================

import { scrapeStock } from '../src/scraper.js';

const DEFAULT_URLS = [
  'https://sklepwaneko.pl/manhwa/kotori/100-perfect-girl/18234-100-perfect-girl-01.html',
  'https://komiksiarnia.pl/index.php?id_product=22817&rewrite=witchblade-tom-1-2&controller=product',
];

const urls = process.argv[2] ? [process.argv[2]] : DEFAULT_URLS;

for (const url of urls) {
  console.log(`\nTest scrapera dla: ${url}\n`);
  const result = await scrapeStock(url);
  console.log('\n--- Wynik ---');
  console.log(`Ilość:    ${result.stock ?? 'nie znaleziono'}`);
  console.log(`ogImage:  ${result.ogImage ?? 'brak'}`);
  console.log(`Blocked:  ${result.blocked}`);
  console.log(`Error:    ${result.error ?? 'brak'}`);
}