// =============================================================================
// scraper.js — Pobieranie HTML (Impit TLS/HTTP2 + retry + detekcja blokad)
//              i parsowanie ilości per domena
// =============================================================================

import { randomBytes } from 'node:crypto';
import * as cheerio from 'cheerio';
import { Impit } from 'impit';
import { createBrowserFetch, browserFallbackEnabled } from './browser-fetch.js';
import { selectMatchingVariants } from './matcher.js';

const TIMEOUT_MS = 30_000;
const MAX_FETCH_ATTEMPTS = 3;
const BROWSER_PROFILES = ['chrome', 'firefox'];
const BLOCKED_STATUS_CODES = new Set([401, 403, 406, 429, 503]);

const FALLBACK_USER_AGENTS = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:135.0) Gecko/20100101 Firefox/135.0',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36',
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36',
];

// =============================================================================
// Cookie Jar (kompatybilny z tough-cookie / impit)
// =============================================================================

export function createCookieJar() {
  const store = new Map();

  const matchesDomain = (hostname, cookieDomain) =>
    hostname === cookieDomain || hostname.endsWith('.' + cookieDomain);

  return {
    setCookie(rawCookie, url, cb) {
      if (rawCookie && url) {
        let host = '';
        try {
          host = new URL(url).hostname.toLowerCase();
        } catch {}

        if (host) {
          const segments = String(rawCookie).split(';').map((s) => s.trim()).filter(Boolean);
          const eqIdx = segments[0]?.indexOf('=') ?? -1;
          if (eqIdx > 0) {
            const name = segments[0].slice(0, eqIdx).trim();
            const value = segments[0].slice(eqIdx + 1).trim();

            let domain = host;
            let expired = value === '';
            for (const attr of segments.slice(1)) {
              const [rawKey, ...rawVal] = attr.split('=');
              const key = rawKey.toLowerCase();
              const attrVal = rawVal.join('=').trim();
              if (key === 'domain' && attrVal) {
                const cleanDomain = attrVal.replace(/^\./, '').toLowerCase();
                if (matchesDomain(host, cleanDomain)) {
                  domain = cleanDomain;
                }
              } else if (key === 'max-age' && Number(attrVal) <= 0) {
                expired = true;
              }
            }

            if (!store.has(domain)) store.set(domain, new Map());
            if (expired) {
              store.get(domain).delete(name);
            } else {
              store.get(domain).set(name, value);
            }
          }
        }
      }

      if (typeof cb === 'function') cb(null);
      return Promise.resolve();
    },

    getCookieString(url, cb) {
      let result = '';
      try {
        const host = new URL(url).hostname.toLowerCase();
        const pairs = [];
        for (const [domain, cookies] of store.entries()) {
          if (matchesDomain(host, domain)) {
            for (const [name, value] of cookies.entries()) {
              pairs.push(`${name}=${value}`);
            }
          }
        }
        result = pairs.join('; ');
      } catch {}

      if (typeof cb === 'function') cb(null, result);
      return Promise.resolve(result);
    },
  };
}

// =============================================================================
// HTTP Client (impit z fallbackiem do Node fetch)
// =============================================================================

const clients = new Map();

function getHttpClient(profile) {
  if (clients.has(profile)) {
    return clients.get(profile);
  }

  let client = null;

  try {
    const cookieJar = createCookieJar();
    const impit = new Impit({
      browser: profile,
      cookieJar,
      timeout: TIMEOUT_MS,
      followRedirects: true,
    });
    client = {
      profile,
      cookieJar,
      fetch: (url, init) => impit.fetch(url, init),
    };
  } catch (errWithJar) {
    try {
      const impit = new Impit({
        browser: profile,
        timeout: TIMEOUT_MS,
        followRedirects: true,
      });
      client = {
        profile,
        cookieJar: null,
        fetch: (url, init) => impit.fetch(url, init),
      };
    } catch (errNoJar) {
      console.warn(`  ⚠ Nie udało się zainicjalizować impit (${profile}): ${errNoJar.message} — używam Node fetch`);
    }
  }

  if (!client) {
    const ua = profile === 'firefox' ? FALLBACK_USER_AGENTS[1] : FALLBACK_USER_AGENTS[0];
    client = {
      profile,
      cookieJar: null,
      fetch: (url, init) =>
        globalThis.fetch(url, {
          ...init,
          headers: {
            'User-Agent': ua,
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
            'Accept-Language': 'pl-PL,pl;q=0.9,en-US;q=0.8,en;q=0.7',
            'Accept-Encoding': 'gzip, deflate, br',
            'DNT': '1',
            'Sec-Fetch-Dest': 'document',
            'Sec-Fetch-Mode': 'navigate',
            'Sec-Fetch-Site': 'none',
            'Sec-Fetch-User': '?1',
            'Cache-Control': 'max-age=0',
            ...(init?.headers || {}),
          },
          signal: AbortSignal.timeout(TIMEOUT_MS),
          redirect: 'follow',
        }),
    };
  }

  clients.set(profile, client);
  return client;
}

function buildNavigationHeaders() {
  return {
    'Accept-Language': 'pl-PL,pl;q=0.9,en-US;q=0.8,en;q=0.7',
  };
}

// =============================================================================
// Detekcja blokad antybotowych
// =============================================================================

/**
 * @param {number} status
 * @param {string} [html='']
 * @returns {string|null} Powód blokady lub null
 */
export function detectBotBlock(status, html = '') {
  if (BLOCKED_STATUS_CODES.has(status)) {
    return `HTTP ${status}`;
  }

  if (!html) return null;

  const head = html.slice(0, 6000).toLowerCase();
  const titleMatch = head.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const pageTitle = titleMatch ? titleMatch[1].trim() : '';

  const blockedByTitle =
    pageTitle === 'access denied' ||
    pageTitle.includes('attention required') ||
    pageTitle.includes('just a moment') ||
    pageTitle.includes('robot or human') ||
    pageTitle.includes('verify you are human');

  const blockedByBody =
    head.includes("you don't have permission to access") ||
    head.includes('errors.edgesuite.net') ||
    head.includes('cf-browser-verification') ||
    head.includes('challenge-platform') ||
    head.includes('_sec/cp_challenge') ||
    head.includes('bm-verify');

  if (blockedByTitle || blockedByBody) {
    return 'Strona blokady antybotowej (Akamai / Cloudflare / Challenge)';
  }

  return null;
}

// =============================================================================
// Parsowanie ilości per domena
// =============================================================================

/**
 * Wyciąga og:image z HTML.
 */
function extractOgImage($) {
  const ogImage =
    $('meta[property="og:image"]').attr('content') ||
    $('meta[property="og:image:url"]').attr('content') ||
    null;
  return ogImage ? ogImage.trim() : null;
}

/**
 * Parser dla sklep-dango.pl
 * Czyta: <p id="StanMagazynowy"><strong itemprop="value">52 egz.</strong></p>
 */
function parseDango(html) {
  const $ = cheerio.load(html);
  const text = (
    $('p#StanMagazynowy strong[itemprop="value"]').first().text() ||
    $('p#StanMagazynowy strong').first().text()
  ).trim();
  const ogImage = extractOgImage($);
  if (!text) return { stock: null, items: [], ogImage };
  const match = text.replace(/\s+/g, '').match(/(\d+)/);
  const stock = match ? parseInt(match[1], 10) : null;

  if (stock !== null) {
    console.log(`  ✓ Znaleziono ilość (sklep-dango.pl): ${stock}`);
  } else {
    console.warn(`  ⚠ Nie znaleziono ilości w HTML (sklep-dango.pl)`);
  }

  return {
    stock,
    items: stock !== null ? [{ size: null, stock }] : [],
    ogImage,
  };
}

/**
 * Wspólny parser dla sklepów opartych na PrestaShop (sklepwaneko.pl, komiksiarnia.pl).
 * Czyta dokładną liczbę sztuk z pola `quantity` w atrybucie `data-product` elementu `#product-details`.
 */
function parsePrestashop(html, domainLabel) {
  const $ = cheerio.load(html);
  let ogImage = extractOgImage($);

  const rawProductJson = $('#product-details').attr('data-product');
  if (!rawProductJson) {
    console.warn(`  ⚠ Brak #product-details[data-product] w HTML (${domainLabel})`);
    return { stock: null, items: [], ogImage };
  }

  let productData;
  try {
    productData = JSON.parse(rawProductJson);
  } catch (err) {
    throw Object.assign(
      new Error(`Błąd parsowania ${domainLabel} data-product: ${err.message}`),
      { noRetry: true }
    );
  }

  if (!ogImage) {
    ogImage =
      productData?.cover?.large?.url ||
      productData?.cover?.bySize?.large_default?.url ||
      null;
  }

  const rawQty = productData?.quantity;
  let parsedQty = null;
  if (typeof rawQty === 'number' && Number.isFinite(rawQty)) {
    parsedQty = Math.trunc(rawQty);
  } else if (typeof rawQty === 'string' && /^-?\d+$/.test(rawQty.trim())) {
    parsedQty = parseInt(rawQty.trim(), 10);
  }

  if (parsedQty === null) {
    console.warn(`  ⚠ Brak liczbowego pola quantity w data-product (${domainLabel})`);
    return { stock: null, items: [], ogImage };
  }

  const stock = Math.max(0, parsedQty);
  console.log(`  ✓ Znaleziono ilość (${domainLabel}): ${stock}`);

  return {
    stock,
    items: [{ size: null, stock }],
    ogImage,
  };
}

/**
 * Wyciąga liczbę sztuk z pola `availability` wariantu Esotiq.
 * Zwraca `null`, jeśli `availability` jest np. tylko wartością logiczną (bez liczby sztuk).
 */
function parseNumericAvailability(availability) {
  if (typeof availability === 'number' && Number.isFinite(availability) && availability >= 0) {
    return Math.trunc(availability);
  }
  if (typeof availability === 'string' && /^\d+$/.test(availability.trim())) {
    return parseInt(availability.trim(), 10);
  }
  return null;
}

/**
 * Parser dla esotiq.com
 * Czyta `props.pageProps.contentData.modelColor.products` z `#__NEXT_DATA__`.
 * Gdy podano `size`, zwraca tylko wybrane rozmiary (brak któregokolwiek = błąd `noRetry`).
 * Gdy `size` jest puste — zwraca wszystkie warianty.
 */
function parseEsotiq(html, size = '') {
  const $ = cheerio.load(html);
  const ogImage = extractOgImage($);
  const nextDataStr = $('#__NEXT_DATA__').html();
  if (!nextDataStr) {
    console.warn('  ⚠ Brak #__NEXT_DATA__ w HTML (esotiq.com)');
    return { stock: null, items: [], ogImage };
  }

  let products;
  try {
    const data = JSON.parse(nextDataStr);
    products = data?.props?.pageProps?.contentData?.modelColor?.products;
  } catch (err) {
    throw Object.assign(
      new Error(`Błąd parsowania Esotiq __NEXT_DATA__: ${err.message}`),
      { noRetry: true }
    );
  }

  if (!Array.isArray(products) || products.length === 0) {
    console.warn('  ⚠ Brak listy wariantów w __NEXT_DATA__ (esotiq.com)');
    return { stock: null, items: [], ogImage };
  }

  const getLabel = (p) => String(p?.size_label || p?.size_code || '').trim();
  const { matched, unmatchedTargets } = selectMatchingVariants(products, size, getLabel);

  if (unmatchedTargets.length > 0) {
    const availableLabels = products.map(getLabel).filter(Boolean);
    throw Object.assign(
      new Error(
        `Nie znaleziono rozmiaru "${unmatchedTargets.join(', ')}" (dostępne warianty: ${availableLabels.join(', ') || 'brak'})`
      ),
      { noRetry: true }
    );
  }

  let total = 0;
  const items = [];
  for (const variant of matched) {
    const label = getLabel(variant) || String(variant.id);
    const qty = parseNumericAvailability(variant.availability);
    if (qty === null) {
      throw Object.assign(
        new Error(`Esotiq nie zwrócił liczbowej ilości dla rozmiaru "${label}"`),
        { noRetry: true }
      );
    }
    total += qty;
    items.push({ size: label, stock: qty });
  }

  const breakdown = items.map((i) => `${i.size} - ${i.stock}`).join('; ');
  const scope = size && size.trim() ? `rozmiar: ${size.trim()}` : 'wszystkie rozmiary';
  console.log(`  ✓ Znaleziono ilość (esotiq.com, ${scope}): ${breakdown}`);

  return { stock: total, items, ogImage };
}

const DOMAIN_PARSERS = {
  'sklep-dango.pl': (html) => parseDango(html),
  'esotiq.com': (html, options) => parseEsotiq(html, options.size || ''),
  'sklepwaneko.pl': (html) => parsePrestashop(html, 'sklepwaneko.pl'),
  'komiksiarnia.pl': (html) => parsePrestashop(html, 'komiksiarnia.pl'),
};

const MANGASTORE_PROBE_QUANTITY = '999999';
const mangastoreTokenCache = new WeakMap();

/**
 * Wyciąga metadane produktu z HTML mangastore.pl (ID produktu, og:image oraz czy jest OutOfStock).
 *
 * @param {string} html
 * @param {string} url
 * @returns {{ productId: string|null, outOfStock: boolean, ogImage: string|null }}
 */
export function parseMangastoreMeta(html, url = '') {
  const $ = cheerio.load(html);
  const ogImage = extractOgImage($);

  const metaAvail = ($('meta[property="product:availability"]').attr('content') || '').toLowerCase();
  const schemaAvail = ($('meta[itemprop="availability"]').attr('content') || '').toLowerCase();
  const outOfStock =
    metaAvail.includes('out of stock') ||
    schemaAvail.includes('outofstock');

  const metaId = ($('meta[property="product:retailer_item_id"]').attr('content') || '').trim();
  const doKoszykaMatch = html.match(/DoKoszyka\(\s*['"]\d+_(\d+)['"]/);
  const urlMatch = url.match(/-p-(\d+)\.html/i);
  const productId = (/^\d+$/.test(metaId) ? metaId : null) || doKoszykaMatch?.[1] || urlMatch?.[1] || null;

  return { productId, outOfStock, ogImage };
}

/**
 * Parsuje odpowiedź JSON z `inne/do_koszyka_ilosc.php` na mangastore.pl.
 *
 * @param {string} jsonText
 * @returns {number}
 */
export function parseMangastoreCartResponse(jsonText) {
  let data;
  try {
    data = JSON.parse(jsonText);
  } catch (err) {
    throw new Error(`Niepoprawny JSON z mangastore.pl: ${err.message}`);
  }

  const entry = Array.isArray(data) ? data[0] : data;
  const rawMessage = String(entry?.komunikat || '');
  const plainMessage = rawMessage.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

  const maxMatch = plainMessage.match(/Maksymalna ilość jaką można dodać do koszyka to:\s*(\d+)/i);
  if (maxMatch) {
    return parseInt(maxMatch[1], 10);
  }

  if (/niedostępny|wyprzedan|brak w magazynie/i.test(plainMessage)) {
    return 0;
  }

  throw new Error(
    plainMessage
      ? `Nie rozpoznano stanu magazynowego z odpowiedzi mangastore.pl: "${plainMessage}"`
      : 'Brak komunikatu o limicie magazynowym z mangastore.pl'
  );
}

async function resolveMangastoreToken(client, url) {
  const cached = mangastoreTokenCache.get(client);
  if (cached) return cached;

  const origin = new URL(url).origin;
  const jsUrl = `${origin}/javascript/skrypty.php`;
  const jsRes = await client.fetch(jsUrl, {
    headers: {
      ...buildNavigationHeaders(),
      'Referer': url,
    },
  });

  const jsBlock = detectBotBlock(jsRes.status);
  if (jsBlock) {
    throw Object.assign(new Error(`${jsBlock} (skrypty.php)`), { isBlocked: true });
  }
  if (!jsRes.ok) {
    throw new Error(`HTTP ${jsRes.status} podczas pobierania skrypty.php`);
  }

  const jsText = await jsRes.text();
  const tokMatch = jsText.match(/do_koszyka_ilosc\.php\?tok=([a-zA-Z0-9]+)/);
  if (!tokMatch) {
    throw Object.assign(
      new Error('Nie znaleziono tokenu tok w skrypty.php na mangastore.pl'),
      { noRetry: true }
    );
  }

  const tok = tokMatch[1];
  mangastoreTokenCache.set(client, tok);
  return tok;
}

/**
 * Pobiera stan magazynowy produktu na mangastore.pl poprzez:
 * 1. Sprawdzenie metadanych HTML (OutOfStock / ID produktu)
 * 2. Pobranie tokenu `tok` z `/javascript/skrypty.php` w tej samej sesji ciasteczek
 * 3. Zapytanie pre-flight POST `/inne/do_koszyka_ilosc.php?tok=...` z dużą ilością
 */
async function fetchMangastoreStock(client, url, html) {
  const { productId, outOfStock, ogImage } = parseMangastoreMeta(html, url);

  if (outOfStock) {
    console.log('  ✓ Znaleziono ilość (mangastore.pl, OutOfStock): 0');
    return { stock: 0, items: [{ size: null, stock: 0 }], ogImage, blocked: false, error: null };
  }

  if (!productId) {
    throw Object.assign(
      new Error('Nie znaleziono ID produktu na stronie mangastore.pl'),
      { noRetry: true }
    );
  }

  const origin = new URL(url).origin;
  const tok = await resolveMangastoreToken(client, url);
  const endpoint = `${origin}/inne/do_koszyka_ilosc.php?tok=${tok}`;
  const body = new URLSearchParams({
    id: productId,
    ilosc: MANGASTORE_PROBE_QUANTITY,
    cechy: '',
    akcja: 'dodaj',
  }).toString();

  const postRes = await client.fetch(endpoint, {
    method: 'POST',
    headers: {
      ...buildNavigationHeaders(),
      'Referer': url,
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'X-Requested-With': 'XMLHttpRequest',
      'Origin': origin,
      'Accept': 'application/json, text/javascript, */*; q=0.01',
    },
    body,
  });

  const postBlock = detectBotBlock(postRes.status);
  if (postBlock) {
    mangastoreTokenCache.delete(client);
    throw Object.assign(new Error(`${postBlock} (do_koszyka_ilosc.php)`), { isBlocked: true });
  }
  if (!postRes.ok) {
    mangastoreTokenCache.delete(client);
    throw new Error(`HTTP ${postRes.status} podczas sprawdzania koszyka mangastore.pl`);
  }

  const jsonText = await postRes.text();
  const stock = parseMangastoreCartResponse(jsonText);
  console.log(`  ✓ Znaleziono ilość (mangastore.pl): ${stock}`);

  return { stock, items: [{ size: null, stock }], ogImage, blocked: false, error: null };
}

const GILDIA_DEFAULT_MAX_ALLOWED = 25;
const GILDIA_OUT_OF_STOCK_RE = /niewystarczaj|niedostęp|nie\s+jest\s+dostępn|wyprzedan|brak|out of stock|not available/i;
const GILDIA_UNAVAILABLE_PRODUCT_RE = /nie\s+jest\s+dostępn|wyprzedan|brak\s+towaru|out of stock/i;
const GILDIA_HTML_UNAVAILABLE_RE = /niedostępn|wyprzedan|brak\s+towaru/i;
const GILDIA_STEP_DELAY_MS = 700;
const gildiaSessionCache = new WeakMap();

/**
 * Wyciąga metadane produktu z HTML gildia.pl (Magento 2: ID produktu, action formularza,
 * przycisk dodania do koszyka, maxAllowed z data-validate, is_salable, tekst dostępności oraz og:image).
 *
 * @param {string} html
 * @returns {{ productId: string|null, action: string|null, hasAddButton: boolean, maxAllowed: number, salable: boolean|null, unavailableInHtml: boolean, ogImage: string|null }}
 */
export function parseGildiaMeta(html) {
  const $ = cheerio.load(html);
  const ogImage = extractOgImage($);

  const form = $('#product_addtocart_form');
  const action = form.attr('action')?.trim() || null;
  const productId = form.find('input[name="product"]').attr('value')?.trim() || null;
  const hasAddButton = form.find('#product-addtocart-button, button.tocart').length > 0;
  const stockBoxText = $('.product-info-stock-sku').text().replace(/\s+/g, ' ').trim();
  const unavailableInHtml = GILDIA_HTML_UNAVAILABLE_RE.test(stockBoxText);

  let maxAllowed = GILDIA_DEFAULT_MAX_ALLOWED;
  const rawValidate = $('#qty').attr('data-validate');
  if (rawValidate) {
    try {
      const parsed = JSON.parse(rawValidate);
      const rawMax = parsed?.['validate-item-quantity']?.maxAllowed;
      if (typeof rawMax === 'number' && Number.isFinite(rawMax) && rawMax > 0) {
        maxAllowed = Math.trunc(rawMax);
      }
    } catch {
      /* zostawiamy domyślny limit */
    }
  }

  let salable = null;
  const salableMatch = html.match(/"is_salable"\s*:\s*"?([^",}\s]+)"?/);
  if (salableMatch) {
    const val = salableMatch[1].toLowerCase();
    if (val === '1' || val === 'true') salable = true;
    else if (val === '0' || val === 'false') salable = false;
  }

  return { productId, action, hasAddButton, maxAllowed, salable, unavailableInHtml, ogImage };
}

/**
 * Pobiera dokładny stan magazynowy produktu na gildia.pl (Magento 2) metodą
 * wyszukiwania binarnego przez koszyk gościa w przedziale 0..maxAllowed (domyślnie 25).
 * Po zakończeniu testu usuwa tymczasową pozycję z koszyka gościa.
 */
async function fetchGildiaStock(client, url, html, options = {}) {
  const { productId, action, hasAddButton, maxAllowed, salable, unavailableInHtml, ogImage } = parseGildiaMeta(html);

  if (salable === false || unavailableInHtml || !hasAddButton || !productId || !action) {
    console.log('  ✓ Znaleziono ilość (gildia.pl, niedostępny / brak przycisku koszyka): 0');
    return { stock: 0, items: [{ size: null, stock: 0 }], ogImage, blocked: false, error: null };
  }

  const origin = new URL(url).origin;
  const stepDelayMs = options.gildiaStepDelayMs ?? GILDIA_STEP_DELAY_MS;
  const ajaxHeaders = {
    ...buildNavigationHeaders(),
    'X-Requested-With': 'XMLHttpRequest',
    'Referer': url,
    'Accept': 'application/json, text/javascript, */*; q=0.01',
  };

  let formKey = gildiaSessionCache.get(client);
  if (!formKey) {
    formKey = randomBytes(8).toString('hex');
    if (client.cookieJar) {
      await client.cookieJar.setCookie(`form_key=${formKey}; Path=/; Domain=gildia.pl`, url);
    }

    // Inicjalizacja sesji gościa (PHPSESSID) raz na klienta — oszczędza zapytania section/load
    const initRes = await client.fetch(`${origin}/customer/section/load/?sections=cart&force_new_section_timestamp=true`, {
      headers: ajaxHeaders,
    });
    const initBlock = detectBotBlock(initRes.status);
    if (initBlock) {
      throw Object.assign(new Error(`${initBlock} (section/load)`), { isBlocked: true });
    }
    if (!initRes.ok) {
      throw new Error(`HTTP ${initRes.status} podczas inicjalizacji sesji gildia.pl`);
    }
    gildiaSessionCache.set(client, formKey);
  }

  let inCart = 0;
  let itemId = null;

  const tryAdd = async (delta) => {
    const body = new URLSearchParams({
      product: productId,
      selected_configurable_option: '',
      related_product: '',
      item: productId,
      form_key: formKey,
      qty: String(delta),
    }).toString();

    const postRes = await client.fetch(action, {
      method: 'POST',
      headers: {
        ...ajaxHeaders,
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'Origin': origin,
      },
      body,
    });
    const postBlock = detectBotBlock(postRes.status);
    if (postBlock) {
      throw Object.assign(new Error(`${postBlock} (checkout/cart/add)`), { isBlocked: true });
    }
    if (!postRes.ok) {
      throw new Error(`HTTP ${postRes.status} podczas sprawdzania koszyka gildia.pl`);
    }

    const msgRes = await client.fetch(`${origin}/customer/section/load/?sections=messages,cart&force_new_section_timestamp=true`, {
      headers: ajaxHeaders,
    });
    const msgBlock = detectBotBlock(msgRes.status);
    if (msgBlock) {
      throw Object.assign(new Error(`${msgBlock} (section/load)`), { isBlocked: true });
    }
    if (!msgRes.ok) {
      throw new Error(`HTTP ${msgRes.status} podczas odczytu odpowiedzi koszyka gildia.pl`);
    }

    const data = await msgRes.json();
    const msgs = Array.isArray(data?.messages?.messages) ? data.messages.messages : [];
    const errorMsg = msgs.find((m) => m?.type === 'error');
    const items = Array.isArray(data?.cart?.items) ? data.cart.items : [];
    const cartItem = items.find((i) => String(i?.product_id) === String(productId)) || items[0] || null;
    const summaryCount = typeof data?.cart?.summary_count === 'number' ? data.cart.summary_count : null;

    return {
      ok: !errorMsg,
      errorText: String(errorMsg?.text || ''),
      inCart: cartItem?.qty ?? summaryCount,
      itemId: cartItem?.item_id ?? null,
    };
  };

  let lo = 0;
  let hi = maxAllowed + 1;
  try {
    let steps = 0;
    while (lo + 1 < hi && steps < 10) {
      if (steps > 0 && stepDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, stepDelayMs));
      }
      steps++;
      const mid = Math.floor((lo + hi) / 2);
      const r = await tryAdd(mid - inCart);
      if (r.ok) {
        lo = mid;
        inCart = typeof r.inCart === 'number' ? r.inCart : mid;
        itemId = r.itemId ?? itemId;
      } else if (GILDIA_UNAVAILABLE_PRODUCT_RE.test(r.errorText)) {
        lo = 0;
        break;
      } else if (GILDIA_OUT_OF_STOCK_RE.test(r.errorText)) {
        hi = mid;
      } else {
        throw new Error(`Nieoczekiwany błąd koszyka gildia.pl: "${r.errorText || 'brak komunikatu'}"`);
      }
    }
  } finally {
    if (itemId !== null) {
      try {
        await client.fetch(`${origin}/checkout/sidebar/removeItem/`, {
          method: 'POST',
          headers: {
            ...ajaxHeaders,
            'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
            'Origin': origin,
          },
          body: new URLSearchParams({ item_id: String(itemId), form_key: formKey }).toString(),
        });
      } catch {
        /* czyszczenie koszyka gościa jest best-effort */
      }
    }
  }

  console.log(`  ✓ Znaleziono ilość (gildia.pl): ${lo}${lo >= maxAllowed ? '+' : ''}`);
  return { stock: lo, items: [{ size: null, stock: lo }], ogImage, blocked: false, error: null };
}

/**
 * Dispatcher parsowania per domena.
 * Tutaj dodajemy kolejne sklepy.
 *
 * @param {string} html
 * @param {string} url
 * @param {{ size?: string }} [options]
 * @returns {{ stock: number|null, items: Array<{ size: string|null, stock: number }>, ogImage: string|null, blocked: false, error: null }}
 */
export function parseStockFromHtml(html, url, options = {}) {
  const domain = new URL(url).hostname.replace(/^www\./, '');
  const parser = DOMAIN_PARSERS[domain];

  if (parser) {
    const result = parser(html, options);
    return { ...result, blocked: false, error: null };
  }

  if (domain === 'mangastore.pl') {
    const { outOfStock, ogImage } = parseMangastoreMeta(html, url);
    if (outOfStock) {
      return { stock: 0, items: [{ size: null, stock: 0 }], ogImage, blocked: false, error: null };
    }
    throw Object.assign(
      new Error('mangastore.pl wymaga sprawdzenia limitu koszyka przez scrapeStock()'),
      { noRetry: true }
    );
  }

  if (domain === 'gildia.pl') {
    const { productId, action, hasAddButton, salable, unavailableInHtml, ogImage } = parseGildiaMeta(html);
    if (salable === false || unavailableInHtml || !hasAddButton || !productId || !action) {
      return { stock: 0, items: [{ size: null, stock: 0 }], ogImage, blocked: false, error: null };
    }
    throw Object.assign(
      new Error('gildia.pl wymaga sprawdzenia limitu koszyka przez scrapeStock()'),
      { noRetry: true }
    );
  }

  throw Object.assign(
    new Error(`Nieznana domena: ${domain} — brak parsera dla tego sklepu`),
    { noRetry: true }
  );
}

// =============================================================================
// Przeglądarka headless (Chrome/Edge) jako ostatnia deska ratunku — tylko tryb lokalny
// =============================================================================

let realBrowserFetch = null;
const browserBlockedHosts = new Set();

/** Prawdziwa przeglądarka headless (Chrome/Edge) z udawaną aktywnością — jedna na cały przebieg. */
export function getRealBrowserFetch() {
  realBrowserFetch ??= createBrowserFetch({ looksBlocked: (html) => detectBotBlock(200, html) });
  return realBrowserFetch;
}

/** Zamyka przeglądarkę, jeśli była uruchomiona. Wywołaj na końcu przebiegu. */
export async function closeBrowsers() {
  await realBrowserFetch?.close();
}

/**
 * Gdy Impit jest zablokowany (np. Akamai wymaga wykonania JS), a skrypt działa lokalnie (domowe IP),
 * próbujemy jeszcze zainstalowanej przeglądarki w trybie headless. W GitHub Actions (tryb cloud) nic nie robi.
 * Host, na którym przeglądarka też zawiodła, jest pomijany do końca przebiegu.
 *
 * @returns {Promise<string|null>} HTML strony albo null
 */
async function fetchHtmlViaBrowser(url, options = {}) {
  const impl = options.browserFetchImpl ?? (!options.fetchImpl && browserFallbackEnabled() ? getRealBrowserFetch() : null);
  if (!impl) return null;

  const blockedHosts = options.browserBlockedHosts ?? browserBlockedHosts;
  const host = new URL(url).hostname;
  if (blockedHosts.has(host)) {
    console.log(`  ⚠ Przeglądarka już zawiodła na ${host} w tym przebiegu — pomijam`);
    return null;
  }

  console.log(`  → Impit zablokowany — próba przez prawdziwą przeglądarkę (headless)...`);
  try {
    const res = await impl(url);
    const html = res.ok ? await res.text() : '';
    if (!res.ok || detectBotBlock(res.status, html)) {
      blockedHosts.add(host);
      console.error(`  ✗ Przeglądarka też zablokowana (HTTP ${res.status})`);
      return null;
    }
    return html;
  } catch (err) {
    console.error(`  ✗ Przeglądarka: ${err.message}`);
    return null;
  }
}

// =============================================================================
// Publiczne API scrapera
// =============================================================================

/**
 * Pobiera stronę produktu i zwraca aktualną ilość (oraz listę wariantów rozmiarowych).
 *
 * @param {string} url
 * @param {{ size?: string, fetchImpl?: Function, maxAttempts?: number, retryDelayMs?: number }} [options]
 * @returns {Promise<{ stock: number|null, items: Array<{ size: string|null, stock: number }>, ogImage: string|null, blocked: boolean, error: string|null }>}
 */
export async function scrapeStock(url, options = {}) {
  const maxAttempts = options.maxAttempts ?? MAX_FETCH_ATTEMPTS;
  const customFetch = options.fetchImpl;
  const getRetryDelay = () => options.retryDelayMs ?? (1200 + Math.random() * 1800);

  console.log(`  → Pobieranie strony...`);

  let lastError = '';
  let allBlocked = true;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const profile = BROWSER_PROFILES[(attempt - 1) % BROWSER_PROFILES.length];
    const client = customFetch ? { fetch: customFetch, cookieJar: null } : getHttpClient(profile);

    try {
      const response = await client.fetch(url, {
        headers: buildNavigationHeaders(),
      });

      const blockFromStatus = detectBotBlock(response.status);
      if (blockFromStatus) {
        throw Object.assign(
          new Error(`${blockFromStatus} ${response.statusText || ''}`.trim()),
          { isBlocked: true }
        );
      }

      if (!response.ok) {
        allBlocked = false;
        const err = new Error(`HTTP ${response.status} ${response.statusText || ''}`.trim());
        if (response.status === 404 || response.status === 410) {
          console.error(`  ✗ Błąd: ${err.message}`);
          return { stock: null, items: [], ogImage: null, blocked: false, error: err.message };
        }
        throw err;
      }

      const html = await response.text();
      const blockFromHtml = detectBotBlock(response.status, html);
      if (blockFromHtml) {
        throw Object.assign(new Error(blockFromHtml), { isBlocked: true });
      }

      allBlocked = false;
      const domain = new URL(url).hostname.replace(/^www\./, '');
      if (domain === 'mangastore.pl') {
        return await fetchMangastoreStock(client, url, html);
      }
      if (domain === 'gildia.pl') {
        return await fetchGildiaStock(client, url, html, options);
      }
      return parseStockFromHtml(html, url, { size: options.size || '' });
    } catch (err) {
      if (!err.isBlocked) {
        allBlocked = false;
      }
      lastError = err.message;
      console.error(`  ✗ [Próba ${attempt}/${maxAttempts}] ${err.message}`);

      if (err.noRetry) {
        break;
      }

      if (attempt < maxAttempts) {
        const delay = getRetryDelay();
        if (delay > 0) {
          await new Promise((resolve) => setTimeout(resolve, delay));
        }
      }
    }
  }

  const hostForBrowser = new URL(url).hostname.replace(/^www\./, '');
  if (allBlocked && (!customFetch || options.browserFetchImpl) && hostForBrowser !== 'mangastore.pl' && hostForBrowser !== 'gildia.pl') {
    const browserHtml = await fetchHtmlViaBrowser(url, options);
    if (browserHtml) {
      console.log(`  ✓ Strona pobrana przez przeglądarkę headless`);
      return parseStockFromHtml(browserHtml, url, { size: options.size || '' });
    }
  }

  return {
    stock: null,
    items: [],
    ogImage: null,
    blocked: allBlocked,
    error: lastError || 'Nieznany błąd pobierania',
  };
}