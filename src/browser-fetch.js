// =============================================================================
// browser-fetch.js — prawdziwa przeglądarka (Chrome/Edge, bez okna) jako "fetch"
//
// Część sklepów (np. next.pl, Akamai Bot Manager) blokuje nawet emulację TLS (impit-fetch.js),
// bo wymaga wykonania JavaScriptu strony (czujniki, ciasteczka _abck). Tu uruchamiamy zainstalowaną
// przeglądarkę w trybie headless przez playwright-core (bez pobierania własnej przeglądarki):
// na Windowsie zawsze jest Edge, a zwykle też Chrome. Zwraca obiekt zgodny z fetch
// (ok, status, statusText, text()), więc można go podać jako `fetchImpl` do scrapera.
// =============================================================================

const NAV_TIMEOUT_MS = 45_000;
const LAUNCH_TIMEOUT_MS = 30_000;
const SETTLE_MS = 15_000;
const PRICE_WAIT_MS = 8_000;

const DEFAULT_CHANNELS = process.env.BROWSER_CHANNEL ? [process.env.BROWSER_CHANNEL] : ['chrome', 'msedge'];

/**
 * Tryb pobierania: "local" (domyślnie poza CI; domowe IP, darmowe metody lokalne przed ScraperAPI)
 * albo "cloud" (GitHub Actions / CI; ScraperAPI od razu dla domen antybotowych).
 * Wymusisz go zmienną SCRAPE_MODE=local|cloud albo flagą --local / --cloud przy uruchomieniu.
 */
export function scrapeMode(env = process.env) {
  const forced = String(env.SCRAPE_MODE ?? '').toLowerCase();
  if (forced === 'local' || forced === 'cloud') return forced;
  return env.CI ? 'cloud' : 'local';
}

/** Czy przeglądarkowy fallback jest dozwolony (tylko w trybie lokalnym i gdy BROWSER_FALLBACK nie jest 0). */
export function browserFallbackEnabled(env = process.env) {
  if (env.BROWSER_FALLBACK === '0') return false;
  if (env.BROWSER_FALLBACK === '1') return true;
  return scrapeMode(env) === 'local';
}

/**
 * @param {{
 *   launcher?: { launch: Function },           // domyślnie chromium z playwright-core
 *   channels?: string[],                        // kolejność prób: zainstalowany Chrome, potem Edge
 *   looksBlocked?: (html: string) => boolean,   // czy HTML to strona blokady (po JS-owych przekierowaniach)
 * }} [options]
 */
export function createBrowserFetch({ launcher, channels = DEFAULT_CHANNELS, looksBlocked = () => false, warmup = true } = {}) {
  let session = null; // Promise<{ browser, context }>
  const warmedOrigins = new Set();
  const pause = (page, min, max) => page.waitForTimeout(min + Math.random() * (max - min));

  /**
   * Akamai nie ufa "zimnej" sesji, która od razu otwiera głęboki link bez żadnej aktywności. Wchodzimy więc
   * najpierw na stronę główną i zachowujemy się jak człowiek (ruch myszy, przewijanie), dzięki czemu skrypt
   * antybotowy zdąży wysłać telemetrię i ustawić ciasteczka sesyjne.
   */
  async function warmUp(page, origin) {
    if (!warmup || warmedOrigins.has(origin)) return;
    warmedOrigins.add(origin);
    try {
      await page.goto(origin + '/', { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
      await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {});
      await pause(page, 1200, 2500);
      for (let i = 0; i < 4; i++) {
        await page.mouse.move(150 + Math.random() * 900, 120 + Math.random() * 500, { steps: 12 + Math.floor(Math.random() * 10) });
        await pause(page, 150, 500);
      }
      await page.mouse.wheel(0, 300 + Math.random() * 400);
      await pause(page, 800, 1600);
    } catch {
      // rozgrzewka jest best-effort
    }
  }

  async function ensureSession() {
    session ??= (async () => {
      const chromium = launcher ?? (await import('playwright-core')).chromium;
      let lastError = null;
      for (const channel of channels) {
        try {
          const browser = await chromium.launch({
            channel,
            headless: true,
            timeout: LAUNCH_TIMEOUT_MS,
            args: ['--disable-blink-features=AutomationControlled', '--no-first-run', '--no-default-browser-check'],
          });
          // Headless zdradza się w User-Agent ("HeadlessChrome"): bierzemy prawdziwy UA tej przeglądarki bez tego słowa.
          const probe = await browser.newPage();
          const ua = await probe.evaluate(() => navigator.userAgent);
          await probe.close();
          const context = await browser.newContext({
            userAgent: String(ua).replace('HeadlessChrome', 'Chrome'),
            locale: 'pl-PL',
            timezoneId: 'Europe/Warsaw',
            viewport: { width: 1366, height: 768 },
            extraHTTPHeaders: { 'Accept-Language': 'pl-PL,pl;q=0.9,en-US;q=0.8,en;q=0.7' },
          });
          return { browser, context, channel };
        } catch (err) {
          lastError = err;
        }
      }
      throw new Error(`Nie udało się uruchomić przeglądarki (${channels.join('/')}): ${lastError?.message ?? 'brak'}`);
    })();
    try {
      return await session;
    } catch (err) {
      session = null; // pozwól spróbować ponownie przy następnym produkcie
      throw err;
    }
  }

  async function browserFetch(url) {
    const { context } = await ensureSession();
    const page = await context.newPage();
    try {
      const origin = new URL(url).origin;
      await warmUp(page, origin);
      const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS, referer: origin + '/' });
      // Akamai/SPA: poczekaj na dokończenie skryptów i pojawienie się ceny.
      await page.waitForLoadState('networkidle', { timeout: SETTLE_MS }).catch(() => {});
      await page.waitForFunction(() => /\d\s*(zł|PLN)/i.test(document.body?.innerText ?? ''), null, { timeout: PRICE_WAIT_MS }).catch(() => {});

      const html = await page.content();
      let status = response?.status() ?? 200;
      let statusText = response?.statusText() ?? '';
      // Challenge Akamai potrafi odpowiedzieć 403/200, a po wykonaniu JS załadować prawdziwą stronę.
      if (status >= 400 && html.length > 5000 && !looksBlocked(html)) {
        status = 200;
        statusText = 'OK';
      }
      return { ok: status >= 200 && status < 300, status, statusText, text: async () => html };
    } finally {
      await page.close().catch(() => {});
    }
  }

  /** Zamyka przeglądarkę (bez tego proces Node nie zakończy się sam). */
  browserFetch.close = async () => {
    if (!session) return;
    const current = session;
    session = null;
    try {
      const { browser } = await current;
      await browser.close();
    } catch {
      // przeglądarka mogła się nie uruchomić
    }
  };

  return browserFetch;
}
