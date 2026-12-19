// =============================================================================
// scripts/probe-product.js — Diagnostyka strony produktu (do pisania nowych parserów)
//
// Pobiera stronę tak jak stock-checker (Impit, a gdy zablokowana — przeglądarka headless
// z domowego IP), zapisuje surowy HTML do pliku i wypisuje sygnały dostępności:
// JSON-LD (availability, offers), teksty o stanie magazynowym, formularz koszyka,
// ukryte pola i atrybuty z limitem ilości.
//
// Użycie (lokalnie, z domowego IP):
//   node scripts/probe-product.js https://gildia.pl/witchblade-tom-1-i-2.html
//
// Wynik: probe-<host>.html (ignorowany przez git) + podsumowanie w konsoli.
// =============================================================================

import { writeFileSync } from 'node:fs';
import * as cheerio from 'cheerio';
import { Impit } from 'impit';
import { createBrowserFetch } from '../src/browser-fetch.js';
import { detectBotBlock } from '../src/scraper.js';

const url = process.argv[2];
if (!url) {
  console.error('Podaj adres produktu: node scripts/probe-product.js <URL>');
  process.exit(1);
}

const host = new URL(url).hostname.replace(/^www\./, '');

async function viaImpit(profile) {
  const impit = new Impit({ browser: profile, timeout: 30_000, followRedirects: true });
  const res = await impit.fetch(url);
  const html = await res.text();
  return { status: res.status, html };
}

async function fetchHtml() {
  for (const profile of ['chrome', 'firefox']) {
    try {
      const { status, html } = await viaImpit(profile);
      const block = detectBotBlock(status, html);
      console.log(`Impit (${profile}): HTTP ${status}${block ? ` — ${block}` : ''}, ${html.length} znaków`);
      if (!block && status < 400) return { html, via: `impit-${profile}` };
    } catch (err) {
      console.log(`Impit (${profile}): błąd ${err.message}`);
    }
  }

  console.log('Próba przez prawdziwą przeglądarkę (headless)...');
  const browser = createBrowserFetch({ looksBlocked: (html) => detectBotBlock(200, html) });
  try {
    const res = await browser(url);
    const html = res.ok ? await res.text() : '';
    const block = detectBotBlock(res.status, html);
    console.log(`Headless: HTTP ${res.status}${block ? ` — ${block}` : ''}, ${html.length} znaków`);
    if (res.ok && !block) return { html, via: 'headless' };
  } catch (err) {
    console.log(`Headless: błąd ${err.message}`);
  } finally {
    await browser.close();
  }
  return null;
}

function clip(text, max = 160) {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

const found = await fetchHtml();
if (!found) {
  console.error('\nNie udało się pobrać strony żadną metodą.');
  process.exitCode = 1;
} else {
  const { html, via } = found;
  const file = `probe-${host}.html`;
  writeFileSync(file, html, 'utf8');
  console.log(`\nPobrano przez: ${via}. Zapisano: ${file} (${html.length} znaków)`);

  const $ = cheerio.load(html);

  console.log('\n--- Tytuł i og:image ---');
  console.log(clip($('title').first().text()));
  console.log($('meta[property="og:image"]').attr('content') ?? 'brak og:image');

  console.log('\n--- JSON-LD (Product / offers) ---');
  let ldCount = 0;
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      const data = JSON.parse($(el).text());
      const nodes = Array.isArray(data) ? data : data['@graph'] ?? [data];
      for (const node of nodes) {
        if (!node || !String(node['@type'] ?? '').includes('Product')) continue;
        ldCount++;
        const offers = [].concat(node.offers ?? []);
        for (const o of offers) {
          const list = o.offers ? [].concat(o.offers) : [o];
          for (const x of list) {
            console.log(`  price=${x.price} ${x.priceCurrency ?? ''} availability=${x.availability ?? 'brak'} inventoryLevel=${JSON.stringify(x.inventoryLevel ?? null)}`);
          }
        }
      }
    } catch {
      /* pomijamy niepoprawny JSON-LD */
    }
  });
  if (!ldCount) console.log('  (brak Product w JSON-LD)');

  console.log('\n--- Teksty o dostępności / stanie ---');
  const re = /(dostępn|niedostępn|na stanie|pozosta|ostatni|szt\.|sztuk|magazyn|wyprzedan|brak towaru|zapowiedź|przedsprzedaż|powiadom)/i;
  const seen = new Set();
  $('body *').each((_, el) => {
    const node = $(el);
    if (node.children().length > 0) return;
    const own = clip(node.text(), 140);
    if (own.length < 4 || !re.test(own)) return;
    // pokazujemy tekst rodzica, żeby widzieć też wartość obok etykiety (np. „Dostępność: 1 dzień roboczy”)
    const text = clip(node.parent().text(), 160);
    if (seen.has(text)) return;
    seen.add(text);
    if (seen.size <= 40) console.log(`  <${el.tagName}${node.attr('class') ? ` class="${clip(node.attr('class'), 60)}"` : ''}> ${text}`);
  });
  if (!seen.size) console.log('  (nic nie znaleziono)');

  console.log('\n--- Formularz koszyka i pola ilości ---');
  $('form').each((_, el) => {
    const f = $(el);
    const hasQty = f.find('input[name*="qty" i], input[name*="ilosc" i], input[name*="quantity" i]').length > 0;
    const hasAdd = /koszyk|add to cart/i.test(f.text()) || f.find('button[type="submit"], input[type="submit"]').length > 0;
    if (!hasQty && !hasAdd) return;
    console.log(`  form action="${clip(f.attr('action') ?? '', 120)}" method="${f.attr('method') ?? 'get'}"`);
    f.find('input').each((__, inp) => {
      const i = $(inp);
      const attrs = ['type', 'name', 'value', 'min', 'max', 'data-max', 'data-stock']
        .map((a) => (i.attr(a) !== undefined ? `${a}="${clip(i.attr(a), 60)}"` : null))
        .filter(Boolean)
        .join(' ');
      console.log(`    <input ${attrs}>`);
    });
  });

  console.log('\n--- Atrybuty z limitem ilości (max / stock / qty) ---');
  let attrCount = 0;
  $('[max], [data-max], [data-stock], [data-qty], [data-quantity], [data-max-qty]').each((_, el) => {
    if (attrCount++ >= 15) return;
    const attrs = el.attribs;
    const keep = Object.entries(attrs).filter(([k]) => /^(id|name|class|max|data-.*(max|stock|qty|quantity).*)$/i.test(k));
    console.log(`  <${el.tagName} ${keep.map(([k, v]) => `${k}="${clip(v, 60)}"`).join(' ')}>`);
  });
  if (!attrCount) console.log('  (brak)');

  console.log('\nGotowe. Wklej ten wynik do rozmowy (plik probe-*.html zostaje u Ciebie, nie jest w repo).');
}
