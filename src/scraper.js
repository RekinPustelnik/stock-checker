// =============================================================================
// scraper.js — Pobieranie HTML (Impit TLS/HTTP2 + retry + detekcja blokad)
//              i parsowanie ilości per domena
// =============================================================================

import * as cheerio from 'cheerio';
import { Impit } from 'impit';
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
// Cookie Jar
// =============================================================================

export function createCookieJar() {
  const store = new Map();

  const matchesDomain = (hostname, cookieDomain) =>
    hostname === cookieDomain || hostname.endsWith('.' + cookieDomain);

  return {
    setCookie(rawCookie, url) {
      if (!rawCookie || !url) return;
      let host;
      try {
        host = new URL(url).hostname.toLowerCase();
      } catch {
        return;
      }

      const segments = rawCookie.split(';').map((s) => s.trim()).filter(Boolean);
      const eqIdx = segments[0]?.indexOf('=') ?? -1;
      if (eqIdx <= 0) return;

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
    },

    getCookieString(url) {
      let host;
      try {
        host = new URL(url).hostname.toLowerCase();
      } catch {
        return '';
      }

      const pairs = [];
      for (const [domain, cookies] of store.entries()) {
        if (matchesDomain(host, domain)) {
          for (const [name, value] of cookies.entries()) {
            pairs.push(`${name}=${value}`);
          }
        }
      }
      return pairs.join('; ');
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

  let client;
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
  } catch {
    // Fallback: Node fetch z pełnymi nagłówkami przeglądarki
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
            'Sec-Fetch-Site': 'same-origin',
            'Sec-Fetch-User': '?1',
            'Sec-CH-UA': '"Chromium";v="136", "Google Chrome";v="136", "Not-A.Brand";v="8"',
            'Sec-CH-UA-Mobile': '?0',
            'Sec-CH-UA-Platform': '"Windows"',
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

function buildRequestHeaders(url) {
  const origin = new URL(url).origin;
  return {
    'Accept-Language': 'pl-PL,pl;q=0.9,en-US;q=0.8,en;q=0.7',
    'Referer': origin + '/',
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
// Origin warmup (zdobycie session cookies przed właściwym requestem)
// =============================================================================

async function warmupOriginCookie(client, url) {
  if (!client.cookieJar) return;
  const origin = new URL(url).origin;
  if (client.cookieJar.getCookieString(url)) return;

  try {
    await client.fetch(origin + '/', {
      headers: { 'Accept-Language': 'pl-PL,pl;q=0.9,en-US;q=0.8,en;q=0.7' },
    });
  } catch {
    // Best-effort warmup only
  }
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
};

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

  throw Object.assign(
    new Error(`Nieznana domena: ${domain} — brak parsera dla tego sklepu`),
    { noRetry: true }
  );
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
        headers: buildRequestHeaders(url),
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
        if (err.isBlocked && !customFetch) {
          const nextProfile = BROWSER_PROFILES[attempt % BROWSER_PROFILES.length];
          await warmupOriginCookie(getHttpClient(nextProfile), url);
        }
      }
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
