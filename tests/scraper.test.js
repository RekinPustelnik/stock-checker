// =============================================================================
// tests/scraper.test.js — Testy jednostkowe parserów i scrapera
// =============================================================================

import assert from 'node:assert/strict';
import {
  detectBotBlock,
  parseStockFromHtml,
  parseMangastoreMeta,
  parseMangastoreCartResponse,
  parseGildiaMeta,
  scrapeStock,
} from '../src/scraper.js';

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    console.log(`  ✓ ${name}`);
    passed++;
  } catch (err) {
    console.error(`  ✗ ${name}`);
    console.error(`    ${err.message}`);
    failed++;
  }
}

// =============================================================================
// detectBotBlock
// =============================================================================

console.log('\n--- detectBotBlock ---');

await test('zwraca null dla normalnej strony', () => {
  assert.equal(detectBotBlock(200, '<html><title>Produkt</title></html>'), null);
});

await test('wykrywa HTTP 403', () => {
  assert.match(detectBotBlock(403, ''), /HTTP 403/);
});

await test('wykrywa HTTP 429', () => {
  assert.match(detectBotBlock(429, ''), /HTTP 429/);
});

await test('wykrywa Cloudflare po tytule', () => {
  assert.ok(detectBotBlock(200, '<html><title>Just a moment...</title></html>'));
});

await test('wykrywa challenge-platform w body', () => {
  assert.ok(detectBotBlock(200, '<html><body>challenge-platform data</body></html>'));
});

await test('zwraca null dla 200 bez oznak blokady', () => {
  assert.equal(detectBotBlock(200), null);
});

// =============================================================================
// parseStockFromHtml — sklep-dango.pl
// =============================================================================

console.log('\n--- parseStockFromHtml (sklep-dango.pl) ---');

const dangoUrl = 'https://sklep-dango.pl/produkt-p-123.html';

await test('parsuje ilość z StanMagazynowy i og:image', () => {
  const html = `
    <html>
      <head><meta property="og:image" content="https://sklep-dango.pl/img/123.webp" /></head>
      <body>
        <p id="StanMagazynowy" itemprop="inventoryLevel">
          <span>Ilość:</span> <strong itemprop="value">52 egz.</strong>
        </p>
      </body>
    </html>
  `;
  const result = parseStockFromHtml(html, dangoUrl);
  assert.equal(result.stock, 52);
  assert.equal(result.ogImage, 'https://sklep-dango.pl/img/123.webp');
  assert.equal(result.blocked, false);
  assert.equal(result.error, null);
});

await test('parsuje ilość = 1 oraz obsługuje www. w domenie', () => {
  const html = `<p id="StanMagazynowy"><strong itemprop="value">1 egz.</strong></p>`;
  const result = parseStockFromHtml(html, 'https://www.sklep-dango.pl/produkt-p-123.html');
  assert.equal(result.stock, 1);
});

await test('parsuje ilość = 0 oraz ilość ze spacją (np. 1 200 egz.)', () => {
  assert.equal(
    parseStockFromHtml(`<p id="StanMagazynowy"><strong itemprop="value">0 egz.</strong></p>`, dangoUrl).stock,
    0
  );
  assert.equal(
    parseStockFromHtml(`<p id="StanMagazynowy"><strong itemprop="value">1 200 egz.</strong></p>`, dangoUrl).stock,
    1200
  );
});

await test('zwraca null gdy brak elementu StanMagazynowy', () => {
  const html = `<html><body><p>Brak informacji</p></body></html>`;
  const result = parseStockFromHtml(html, dangoUrl);
  assert.equal(result.stock, null);
});

await test('rzuca błąd dla nieznanej domeny', () => {
  assert.throws(
    () => parseStockFromHtml('<html></html>', 'https://nieznany-sklep.pl/produkt'),
    /Nieznana domena/
  );
});

// =============================================================================
// parseStockFromHtml — PrestaShop (sklepwaneko.pl, komiksiarnia.pl)
// =============================================================================

console.log('\n--- parseStockFromHtml (PrestaShop: sklepwaneko.pl, komiksiarnia.pl) ---');

const wanekoUrl = 'https://sklepwaneko.pl/manhwa/kotori/100-perfect-girl/18234-100-perfect-girl-01.html';
const komiksiarniaUrl = 'https://komiksiarnia.pl/index.php?id_product=22817&rewrite=witchblade-tom-1-2&controller=product';

await test('parsuje ilość i og:image z data-product dla sklepwaneko.pl', () => {
  const dataProduct = JSON.stringify({
    id: 18234,
    quantity: 3,
    allow_oosp: 0,
    cover: { large: { url: 'https://sklepwaneko.pl/71105-large_default/100-perfect-girl-01.jpg' } },
  }).replace(/"/g, '&quot;');

  const html = `
    <html>
      <body>
        <div id="product-details" data-product="${dataProduct}"></div>
      </body>
    </html>
  `;
  const result = parseStockFromHtml(html, wanekoUrl);
  assert.equal(result.stock, 3);
  assert.deepEqual(result.items, [{ size: null, stock: 3 }]);
  assert.equal(result.ogImage, 'https://sklepwaneko.pl/71105-large_default/100-perfect-girl-01.jpg');
});

await test('parsuje ilość dla komiksiarnia.pl i normalizuje ujemny stan (allow_oosp) do 0', () => {
  const htmlOk = `
    <html>
      <head><meta property="og:image" content="https://komiksiarnia.pl/img/witchblade.jpg" /></head>
      <body><div id="product-details" data-product='{"id":22817,"quantity":7}'></div></body>
    </html>
  `;
  const resOk = parseStockFromHtml(htmlOk, komiksiarniaUrl);
  assert.equal(resOk.stock, 7);
  assert.equal(resOk.ogImage, 'https://komiksiarnia.pl/img/witchblade.jpg');

  const htmlNeg = `<div id="product-details" data-product='{"id":22817,"quantity":-2}'></div>`;
  assert.equal(parseStockFromHtml(htmlNeg, komiksiarniaUrl).stock, 0);
});

await test('zwraca null gdy brak #product-details w PrestaShop', () => {
  const res = parseStockFromHtml('<html><body>Brak danych</body></html>', komiksiarniaUrl);
  assert.equal(res.stock, null);
});

// =============================================================================
// parseStockFromHtml — esotiq.com
// =============================================================================

console.log('\n--- parseStockFromHtml (esotiq.com) ---');

const esotiqUrl = 'https://esotiq.com/pl/pl/legginsy-wet-czarny-44131-99X';

function makeEsotiqHtml(products, ogImage = 'https://cdn-esotiq.appchance.shop/img.jpg') {
  const nextData = JSON.stringify({
    props: {
      pageProps: {
        contentData: {
          modelColor: { products },
        },
      },
    },
  });
  return `
    <html>
      <head><meta property="og:image" content="${ogImage}" /></head>
      <body><script id="__NEXT_DATA__" type="application/json">${nextData}</script></body>
    </html>
  `;
}

await test('sumuje ilość wszystkich rozmiarów gdy kolumna Rozmiar jest pusta', () => {
  const html = makeEsotiqHtml([
    { id: '1-S/M', size_label: 'S/M', availability: 39 },
    { id: '1-L/XL', size_label: 'L/XL', availability: 34 },
  ]);
  const result = parseStockFromHtml(html, esotiqUrl);
  assert.equal(result.stock, 73);
  assert.deepEqual(result.items, [
    { size: 'S/M', stock: 39 },
    { size: 'L/XL', stock: 34 },
  ]);
  assert.equal(result.ogImage, 'https://cdn-esotiq.appchance.shop/img.jpg');
});

await test('zwraca ilość wyłącznie dla wskazanego rozmiaru (np. S/M)', () => {
  const html = makeEsotiqHtml([
    { id: '1-S/M', size_label: 'S/M', availability: 39 },
    { id: '1-L/XL', size_label: 'L/XL', availability: 34 },
  ]);
  const result = parseStockFromHtml(html, esotiqUrl, { size: 's/m' });
  assert.equal(result.stock, 39);
  assert.deepEqual(result.items, [{ size: 'S/M', stock: 39 }]);
});

await test('zwraca wybrane rozmiary po przecinku bez podwójnego liczenia duplikatów', () => {
  const html = makeEsotiqHtml([
    { id: '1-S', size_label: 'S', availability: 5 },
    { id: '1-S/M', size_label: 'S/M', availability: 10 },
    { id: '1-L', size_label: 'L', availability: 8 },
  ]);
  // Dokładne "S" nie powinno wliczać "S/M"
  const onlyS = parseStockFromHtml(html, esotiqUrl, { size: 'S' });
  assert.deepEqual(onlyS.items, [{ size: 'S', stock: 5 }]);
  // Lista po przecinku oraz duplikat w zapytaniu
  const multi = parseStockFromHtml(html, esotiqUrl, { size: 'S, L, S' });
  assert.deepEqual(multi.items, [
    { size: 'S', stock: 5 },
    { size: 'L', stock: 8 },
  ]);
});

await test('rzuca błąd gdy choć jeden z wybranych po przecinku rozmiarów nie istnieje', () => {
  const html = makeEsotiqHtml([
    { id: '1-S/M', size_label: 'S/M', availability: 39 },
  ]);
  assert.throws(
    () => parseStockFromHtml(html, esotiqUrl, { size: 'S/M, XXL' }),
    /Nie znaleziono rozmiaru "XXL"/
  );
});

await test('poprawnie obsługuje stan 0 egz. w wariancie', () => {
  const html = makeEsotiqHtml([
    { id: '1-S', size_label: 'S', availability: 0 },
    { id: '1-M', size_label: 'M', availability: 4 },
  ]);
  assert.equal(parseStockFromHtml(html, esotiqUrl, { size: 'S' }).stock, 0);
});

await test('rzuca błąd noRetry gdy podany rozmiar nie istnieje na stronie', () => {
  const html = makeEsotiqHtml([
    { id: '1-S/M', size_label: 'S/M', availability: 39 },
  ]);
  assert.throws(
    () => parseStockFromHtml(html, esotiqUrl, { size: 'XXL' }),
    /Nie znaleziono rozmiaru "XXL"/
  );
});

await test('rzuca błąd gdy availability nie jest liczbą (np. boolean)', () => {
  const html = makeEsotiqHtml([
    { id: '1-S/M', size_label: 'S/M', availability: true },
  ]);
  assert.throws(
    () => parseStockFromHtml(html, esotiqUrl, { size: 'S/M' }),
    /nie zwrócił liczbowej ilości/
  );
});

await test('scrapeStock nie ponawia przy brakującym rozmiarze w esotiq.com', async () => {
  const html = makeEsotiqHtml([{ id: '1-S/M', size_label: 'S/M', availability: 39 }]);
  let calls = 0;
  const result = await scrapeStock(esotiqUrl, {
    size: 'XXL',
    maxAttempts: 3,
    retryDelayMs: 0,
    fetchImpl: async () => {
      calls++;
      return { ok: true, status: 200, statusText: 'OK', text: async () => html };
    },
  });
  assert.equal(calls, 1);
  assert.equal(result.blocked, false);
  assert.match(result.error, /Nie znaleziono rozmiaru/);
});

// =============================================================================
// mangastore.pl
// =============================================================================

console.log('\n--- mangastore.pl ---');

const mangastoreUrl = 'https://mangastore.pl/gantz-01-oprawa-twarda-p-6775.html';

await test('parseMangastoreMeta wyciąga ID produktu, og:image i status dostępności', () => {
  const html = `
    <html>
      <head>
        <meta property="og:image" content="https://mangastore.pl/img/6775.jpg" />
        <meta property="product:availability" content="in stock" />
        <meta property="product:retailer_item_id" content="6775" />
      </head>
      <body><span onclick="return DoKoszyka('82231_6775','dodaj',0,0)">Dodaj</span></body>
    </html>
  `;
  const meta = parseMangastoreMeta(html, mangastoreUrl);
  assert.deepEqual(meta, {
    productId: '6775',
    outOfStock: false,
    ogImage: 'https://mangastore.pl/img/6775.jpg',
  });
});

await test('parseMangastoreCartResponse wyciąga maksymalną ilość z komunikatu JSON', () => {
  const json = JSON.stringify([
    {
      komunikat: 'Aktualnie w magazynie nie ma wystarczającej ilości. Maksymalna ilość jaką można dodać do koszyka to: <b>25</b> szt.. ',
      ilosc: 1,
      nazwa: 'Gantz #01 (oprawa twarda)',
      id_inputa: '',
    },
  ]);
  assert.equal(parseMangastoreCartResponse(json), 25);
});

await test('scrapeStock dla mangastore.pl pobiera tok ze skrypty.php i parsuje stan z do_koszyka_ilosc.php', async () => {
  const seen = [];
  const result = await scrapeStock(mangastoreUrl, {
    retryDelayMs: 0,
    fetchImpl: async (targetUrl, init) => {
      seen.push({ targetUrl, method: init?.method || 'GET', body: init?.body || '' });
      if (targetUrl === mangastoreUrl) {
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          text: async () => '<meta property="product:retailer_item_id" content="6775" /><meta property="og:image" content="https://mangastore.pl/img/6775.jpg" />',
        };
      }
      if (targetUrl === 'https://mangastore.pl/javascript/skrypty.php') {
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          text: async () => '$.post("inne/do_koszyka_ilosc.php?tok=abc123",{id:podzielId[1]});',
        };
      }
      if (targetUrl === 'https://mangastore.pl/inne/do_koszyka_ilosc.php?tok=abc123') {
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          text: async () => JSON.stringify([{ komunikat: 'Maksymalna ilość jaką można dodać do koszyka to: <b>25</b> szt..' }]),
        };
      }
      throw new Error(`Nieoczekiwany URL: ${targetUrl}`);
    },
  });

  assert.equal(seen.length, 3);
  assert.equal(seen[2].method, 'POST');
  assert.match(seen[2].body, /id=6775/);
  assert.match(seen[2].body, /akcja=dodaj/);
  assert.deepEqual(result, {
    stock: 25,
    items: [{ size: null, stock: 25 }],
    ogImage: 'https://mangastore.pl/img/6775.jpg',
    blocked: false,
    error: null,
  });
});

await test('scrapeStock dla mangastore.pl zwraca 0 bez zapytań koszykowych gdy meta=OutOfStock', async () => {
  let calls = 0;
  const result = await scrapeStock(mangastoreUrl, {
    retryDelayMs: 0,
    fetchImpl: async () => {
      calls++;
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        text: async () => '<meta property="product:availability" content="out of stock" />',
      };
    },
  });
  assert.equal(calls, 1);
  assert.equal(result.stock, 0);
});

// =============================================================================
// gildia.pl
// =============================================================================

console.log('\n--- gildia.pl ---');

const gildiaUrl = 'https://gildia.pl/witchblade-tom-1-i-2.html';
const gildiaAction = 'https://gildia.pl/checkout/cart/add/uenc/abc/product/750070/';

function makeGildiaHtml({
  productId = '750070',
  action = gildiaAction,
  maxAllowed = 25,
  isSalable = '1',
  includeForm = true,
  includeAddButton = true,
  availabilityText = 'Dostępność: 1 dzień roboczy',
} = {}) {
  const addBtn = includeAddButton ? `<button type="submit" id="product-addtocart-button" class="action primary tocart">Do koszyka</button>` : '';
  const form = includeForm
    ? `<form id="product_addtocart_form" action="${action}" method="post">
         <input type="hidden" name="product" value="${productId}" />
         <input type="hidden" name="form_key" value="cachedKey1234567" />
         <input type="number" name="qty" id="qty" value="1" data-validate='${JSON.stringify({ 'required-number': true, 'validate-item-quantity': { maxAllowed } })}' />
         ${addBtn}
       </form>`
    : '';
  const salableScript = isSalable === null ? '' : `<script>var p = {"id":${productId},"type":"simple","is_salable":"${isSalable}"};</script>`;
  return `
    <html>
      <head><meta property="og:image" content="https://gildia.pl/img/witchblade.jpg" /></head>
      <body>
        <div class="product-info-stock-sku">${availabilityText}</div>
        ${salableScript}
        ${form}
      </body>
    </html>
  `;
}

function makeGildiaFetchMock(actualStock, html = makeGildiaHtml()) {
  let cartQty = 0;
  let removedItemId = null;
  let lastError = null;
  const calls = [];

  const fetchImpl = async (targetUrl, init) => {
    calls.push({ targetUrl, method: init?.method || 'GET', body: init?.body || '' });

    if (targetUrl === gildiaUrl) {
      return { ok: true, status: 200, statusText: 'OK', text: async () => html };
    }
    if (targetUrl.includes('/customer/section/load/?sections=cart')) {
      return { ok: true, status: 200, statusText: 'OK', json: async () => ({ cart: { summary_count: cartQty, items: [] } }) };
    }
    if (targetUrl === gildiaAction) {
      const params = new URLSearchParams(init.body);
      const delta = Number(params.get('qty'));
      if (cartQty + delta <= actualStock) {
        cartQty += delta;
        lastError = null;
      } else {
        lastError = 'Niewystarczająca liczba produktów w sprzedaży';
      }
      return { ok: true, status: 200, statusText: 'OK', text: async () => '{}' };
    }
    if (targetUrl.includes('/customer/section/load/?sections=messages,cart')) {
      const messages = lastError ? [{ type: 'error', text: lastError }] : [];
      const items = cartQty > 0 ? [{ item_id: 999, product_id: '750070', qty: cartQty }] : [];
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        json: async () => ({ messages: { messages }, cart: { summary_count: cartQty, items } }),
      };
    }
    if (targetUrl.endsWith('/checkout/sidebar/removeItem/')) {
      const params = new URLSearchParams(init.body);
      removedItemId = params.get('item_id');
      cartQty = 0;
      return { ok: true, status: 200, statusText: 'OK', text: async () => '{"success":true}' };
    }
    throw new Error(`Nieoczekiwany URL: ${targetUrl}`);
  };

  return { fetchImpl, calls, getRemovedItemId: () => removedItemId, getCartQty: () => cartQty };
}

await test('parseGildiaMeta wyciąga productId, action, hasAddButton, maxAllowed, is_salable, unavailableInHtml i og:image', () => {
  const meta = parseGildiaMeta(makeGildiaHtml());
  assert.deepEqual(meta, {
    productId: '750070',
    action: gildiaAction,
    hasAddButton: true,
    maxAllowed: 25,
    salable: true,
    unavailableInHtml: false,
    ogImage: 'https://gildia.pl/img/witchblade.jpg',
  });
});

await test('scrapeStock dla gildia.pl znajduje dokładny stan wyszukiwaniem binarnym i czyści koszyk', async () => {
  const mock = makeGildiaFetchMock(6);
  const result = await scrapeStock(gildiaUrl, { retryDelayMs: 0, gildiaStepDelayMs: 0, fetchImpl: mock.fetchImpl });
  assert.deepEqual(result, {
    stock: 6,
    items: [{ size: null, stock: 6 }],
    ogImage: 'https://gildia.pl/img/witchblade.jpg',
    blocked: false,
    error: null,
  });
  assert.equal(mock.getRemovedItemId(), '999');
  assert.equal(mock.getCartQty(), 0);
});

await test('scrapeStock dla gildia.pl obsługuje stan 25+ (cap na maxAllowed)', async () => {
  const mock = makeGildiaFetchMock(40);
  const result = await scrapeStock(gildiaUrl, { retryDelayMs: 0, gildiaStepDelayMs: 0, fetchImpl: mock.fetchImpl });
  assert.equal(result.stock, 25);
  assert.equal(mock.getRemovedItemId(), '999');
});

await test('scrapeStock dla gildia.pl zwraca 0 bez zapytań koszykowych gdy is_salable=0 lub brak formularza', async () => {
  const mock = makeGildiaFetchMock(0, makeGildiaHtml({ isSalable: '0', includeForm: false }));
  const result = await scrapeStock(gildiaUrl, { retryDelayMs: 0, gildiaStepDelayMs: 0, fetchImpl: mock.fetchImpl });
  assert.equal(result.stock, 0);
  assert.equal(mock.calls.length, 1);
});

await test('scrapeStock dla gildia.pl zwraca 0 bez zapytań koszykowych gdy brak przycisku koszyka lub "Niedostępne" w HTML', async () => {
  const html = makeGildiaHtml({ isSalable: null, includeAddButton: false, availabilityText: 'Dostępność: Niedostępne' });
  const mock = makeGildiaFetchMock(0, html);
  const result = await scrapeStock(gildiaUrl, { retryDelayMs: 0, gildiaStepDelayMs: 0, fetchImpl: mock.fetchImpl });
  assert.equal(result.stock, 0);
  assert.equal(mock.calls.length, 1);
});

await test('scrapeStock dla gildia.pl przerywa od razu i zwraca 0 dla "Produktu, który próbujesz dodać, nie jest dostępny."', async () => {
  const html = makeGildiaHtml();
  let cartPosts = 0;
  const fetchImpl = async (targetUrl) => {
    if (targetUrl === gildiaUrl) {
      return { ok: true, status: 200, statusText: 'OK', text: async () => html };
    }
    if (targetUrl.includes('/customer/section/load/?sections=cart')) {
      return { ok: true, status: 200, statusText: 'OK', json: async () => ({ cart: { summary_count: 0, items: [] } }) };
    }
    if (targetUrl === gildiaAction) {
      cartPosts++;
      return { ok: true, status: 200, statusText: 'OK', text: async () => '{}' };
    }
    if (targetUrl.includes('/customer/section/load/?sections=messages,cart')) {
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        json: async () => ({
          messages: { messages: [{ type: 'error', text: 'Produktu, który próbujesz dodać, nie jest dostępny.' }] },
          cart: { summary_count: 0, items: [] },
        }),
      };
    }
    throw new Error(`Nieoczekiwany URL: ${targetUrl}`);
  };
  const result = await scrapeStock(gildiaUrl, { retryDelayMs: 0, gildiaStepDelayMs: 0, fetchImpl });
  assert.equal(result.stock, 0);
  assert.equal(result.error, null);
  assert.equal(cartPosts, 1);
});

await test('parseStockFromHtml rzuca błąd wymagający scrapeStock dla dostępnego produktu gildia.pl', () => {
  assert.throws(
    () => parseStockFromHtml(makeGildiaHtml(), gildiaUrl),
    /gildia\.pl wymaga sprawdzenia limitu koszyka/
  );
});

// =============================================================================
// scrapeStock (mockowany fetch)
// =============================================================================

console.log('\n--- scrapeStock (mock fetch) ---');

await test('pobiera i parsuje poprawną odpowiedź 200', async () => {
  const result = await scrapeStock(dangoUrl, {
    retryDelayMs: 0,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      statusText: 'OK',
      text: async () => '<p id="StanMagazynowy"><strong itemprop="value">42 egz.</strong></p>',
    }),
  });
  assert.deepEqual(result, {
    stock: 42,
    items: [{ size: null, stock: 42 }],
    ogImage: null,
    blocked: false,
    error: null,
  });
});

await test('ponawia po przejściowym błędzie 500 i kończy sukcesem', async () => {
  let calls = 0;
  const result = await scrapeStock(dangoUrl, {
    maxAttempts: 3,
    retryDelayMs: 0,
    fetchImpl: async () => {
      calls++;
      if (calls === 1) {
        return { ok: false, status: 500, statusText: 'Server Error', text: async () => '' };
      }
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        text: async () => '<p id="StanMagazynowy"><strong itemprop="value">17 egz.</strong></p>',
      };
    },
  });
  assert.equal(calls, 2);
  assert.equal(result.stock, 17);
  assert.equal(result.blocked, false);
});

await test('nie ponawia przy HTTP 404', async () => {
  let calls = 0;
  const result = await scrapeStock(dangoUrl, {
    maxAttempts: 3,
    retryDelayMs: 0,
    fetchImpl: async () => {
      calls++;
      return { ok: false, status: 404, statusText: 'Not Found', text: async () => '' };
    },
  });
  assert.equal(calls, 1);
  assert.equal(result.stock, null);
  assert.equal(result.blocked, false);
  assert.match(result.error, /HTTP 404/);
});

await test('oznacza blocked=true gdy wszystkie próby dostaną HTTP 403', async () => {
  let calls = 0;
  const result = await scrapeStock(dangoUrl, {
    maxAttempts: 2,
    retryDelayMs: 0,
    fetchImpl: async () => {
      calls++;
      return { ok: false, status: 403, statusText: 'Forbidden', text: async () => '' };
    },
  });
  assert.equal(calls, 2);
  assert.equal(result.blocked, true);
  assert.equal(result.stock, null);
});

await test('nie ponawia dla nieznanej domeny', async () => {
  let calls = 0;
  const result = await scrapeStock('https://nieznany-sklep.pl/p-1.html', {
    maxAttempts: 3,
    retryDelayMs: 0,
    fetchImpl: async () => {
      calls++;
      return { ok: true, status: 200, statusText: 'OK', text: async () => '<html></html>' };
    },
  });
  assert.equal(calls, 1);
  assert.equal(result.blocked, false);
  assert.match(result.error, /Nieznana domena/);
});

// =============================================================================
// Przeglądarka headless (tryb lokalny)
// =============================================================================

await test('scrapeStock: Impit zablokowany -> przeglądarka headless zwraca stan (blocked: false)', async () => {
  const html = makeEsotiqHtml([{ id: '1-S/M', size_label: 'S/M', availability: 7 }]);
  let browserCalls = 0;
  const result = await scrapeStock(esotiqUrl, {
    size: 'S/M',
    maxAttempts: 2,
    retryDelayMs: 0,
    browserBlockedHosts: new Set(),
    fetchImpl: async () => ({ ok: false, status: 403, statusText: 'Forbidden', text: async () => '' }),
    browserFetchImpl: async () => {
      browserCalls++;
      return { ok: true, status: 200, statusText: 'OK', text: async () => html };
    },
  });
  assert.equal(browserCalls, 1);
  assert.equal(result.blocked, false);
  assert.equal(result.stock, 7);
});

await test('scrapeStock: przeglądarka też zablokowana -> blocked: true, host pomijany przy kolejnym produkcie', async () => {
  const blockedHosts = new Set();
  let browserCalls = 0;
  const opts = {
    size: 'S/M',
    maxAttempts: 1,
    retryDelayMs: 0,
    browserBlockedHosts: blockedHosts,
    fetchImpl: async () => ({ ok: false, status: 403, statusText: 'Forbidden', text: async () => '' }),
    browserFetchImpl: async () => {
      browserCalls++;
      return { ok: false, status: 403, statusText: 'Forbidden', text: async () => '' };
    },
  };
  const first = await scrapeStock(esotiqUrl, opts);
  const second = await scrapeStock('https://esotiq.com/pl/pl/inny-produkt-1', opts);
  assert.equal(first.blocked, true);
  assert.equal(second.blocked, true);
  assert.equal(browserCalls, 1, 'Przeglądarka próbowana tylko raz na host');
});

await test('scrapeMode: lokalny poza CI, cloud w CI (GitHub nie uruchamia przeglądarki), wymuszenie SCRAPE_MODE', async () => {
  const { scrapeMode, browserFallbackEnabled } = await import('../src/browser-fetch.js');
  assert.equal(scrapeMode({}), 'local');
  assert.equal(scrapeMode({ CI: 'true' }), 'cloud');
  assert.equal(scrapeMode({ CI: 'true', SCRAPE_MODE: 'local' }), 'local');
  assert.equal(browserFallbackEnabled({ CI: 'true' }), false);
  assert.equal(browserFallbackEnabled({}), true);
  assert.equal(browserFallbackEnabled({ BROWSER_FALLBACK: '0' }), false);
});

// =============================================================================
// Podsumowanie
// =============================================================================

console.log(`\n=== Wyniki: ${passed} ✓, ${failed} ✗ ===\n`);
if (failed > 0) process.exit(1);