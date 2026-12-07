// =============================================================================
// index.js — Główna logika stock-checkera
// =============================================================================

import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { scrapeStock } from './scraper.js';
import { getProducts, updateStock, incrementErrorCount, formatDate } from './sheets.js';
import {
  sendThresholdAlert,
  sendDailyPing,
  sendStockIncrease,
  sendErrorAlert,
  sendSummary,
} from './discord.js';

const ERROR_ALERT_THRESHOLD = 5;

// Progi jednorazowych powiadomień (rosnąco — przy dużym spadku łapiemy najniższy przekroczony próg)
export const ALERT_THRESHOLDS = [1, 10, 50, 100];

// Minimalny czas między codziennymi pingami (ms)
export const DAILY_PING_INTERVAL_MS = 24 * 60 * 60 * 1000;

// =============================================================================
// Parsowanie i formatowanie pól (skalar lub "L - 5; XL - 3")
// =============================================================================

export function parseStockNumber(val) {
  if (val === null || val === undefined) return null;
  if (typeof val === 'number') return Number.isFinite(val) ? Math.trunc(val) : null;
  const cleaned = String(val).trim();
  if (!/^\d+$/.test(cleaned)) return null;
  return parseInt(cleaned, 10);
}

/**
 * Parsuje datę w formacie polskim "DD.MM.YYYY, HH:MM" do timestampu (wall-clock UTC),
 * dzięki czemu porównania działają identycznie niezależnie od strefy czasowej systemu.
 *
 * @param {string} dateStr
 * @returns {number|null}
 */
export function parsePolishDate(dateStr) {
  if (!dateStr || typeof dateStr !== 'string') return null;
  const match = dateStr.trim().match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})[,\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!match) return null;

  const [, day, month, year, hour, minute, second = '0'] = match;
  const timestamp = Date.UTC(
    parseInt(year, 10),
    parseInt(month, 10) - 1,
    parseInt(day, 10),
    parseInt(hour, 10),
    parseInt(minute, 10),
    parseInt(second, 10)
  );
  return Number.isNaN(timestamp) ? null : timestamp;
}

function parseDateValue(val) {
  if (!val || typeof val !== 'string') return null;
  const trimmed = val.trim();
  return parsePolishDate(trimmed) !== null ? trimmed : null;
}

function parseSizeEntry(entry, parseValue, fallbackRegex) {
  const sepIdx = entry.lastIndexOf(' - ');
  if (sepIdx > 0) {
    const label = entry.slice(0, sepIdx).trim();
    const rawVal = entry.slice(sepIdx + 3).trim();
    const parsed = parseValue(rawVal);
    if (label && parsed !== null) {
      return { label, value: parsed };
    }
  }

  if (fallbackRegex) {
    const m = entry.match(fallbackRegex);
    if (m) {
      const label = m[1].trim();
      const parsed = parseValue(m[2].trim());
      if (label && parsed !== null) {
        return { label, value: parsed };
      }
    }
  }

  return null;
}

/**
 * Parsuje wartość komórki arkusza, która może być pojedynczą wartością ("50")
 * albo listą per rozmiar ("L - 5; XL - 3").
 *
 * @template T
 * @param {string|number|null|undefined} raw
 * @param {(val: string|number) => T|null} parseValue
 * @param {RegExp} [fallbackRegex]
 * @returns {{ scalar: T|null, map: Map<string, { label: string, value: T }> }}
 */
export function parseSizeField(raw, parseValue, fallbackRegex) {
  const map = new Map();
  if (raw === null || raw === undefined || raw === '') {
    return { scalar: null, map };
  }

  if (typeof raw === 'number') {
    return { scalar: parseValue(raw), map };
  }

  const str = String(raw).trim();
  if (!str) {
    return { scalar: null, map };
  }

  const parts = str.split(/\s*;\s*/).filter(Boolean);
  const parsedEntries = parts.map((part) => parseSizeEntry(part, parseValue, fallbackRegex));

  if (parsedEntries.length > 0 && parsedEntries.every((entry) => entry !== null)) {
    for (const entry of parsedEntries) {
      map.set(entry.label.toLowerCase(), entry);
    }
    return { scalar: null, map };
  }

  return { scalar: parseValue(str), map };
}

const NUMERIC_ENTRY_FALLBACK = /^(.+?)\s*-\s*(\d+)$/;
const DATE_ENTRY_FALLBACK = /^(.+?)\s*-\s*(\d{1,2}\.\d{1,2}\.\d{4}(?:[,\s]+\d{1,2}:\d{2}(?::\d{2})?)?)$/;

// =============================================================================
// Logika decyzji powiadomień
// =============================================================================

/**
 * Sprawdza, czy należy wysłać alert progu jednorazowego.
 * Warunek: nowa ilość < próg ORAZ punkt odniesienia ("powiadomionoPrzy" lub poprzednia ilość) >= próg.
 *
 * @param {number} newStock
 * @param {number|null} oldStock
 * @param {number|null} powiadomionoPrzy - Ilość przy ostatnim alercie
 * @returns {number|null} Najniższy nowo przekroczony próg lub null
 */
export function getThresholdToAlert(newStock, oldStock, powiadomionoPrzy) {
  const prevRef =
    powiadomionoPrzy === null || powiadomionoPrzy === undefined
      ? oldStock
      : Math.max(powiadomionoPrzy, oldStock ?? -Infinity);
  if (prevRef === null || prevRef === undefined) return null;

  for (const threshold of ALERT_THRESHOLDS) {
    if (newStock < threshold && prevRef >= threshold) {
      return threshold;
    }
  }
  return null;
}

/**
 * Sprawdza, czy należy wysłać codzienny ping (ilość < 10, minęło >= 24h od ostatniego powiadomienia).
 *
 * @param {number} newStock
 * @param {string} dataPowiadomienia - Timestamp ostatniego powiadomienia w strefie Europe/Warsaw
 * @param {Date} [now=new Date()]
 * @returns {boolean}
 */
export function shouldSendDailyPing(newStock, dataPowiadomienia, now = new Date()) {
  if (newStock <= 0) return false;
  if (newStock >= 10) return false;
  if (!dataPowiadomienia) return true;

  const lastNotifMs = parsePolishDate(dataPowiadomienia);
  const nowMs = parsePolishDate(formatDate(now));
  if (lastNotifMs === null || nowMs === null) return true;

  return nowMs - lastNotifMs >= DAILY_PING_INTERVAL_MS;
}

/**
 * Wylicza decyzję o powiadomieniu i payload aktualizacji dla pojedynczego stanu (1 rozmiar / brak rozmiarów).
 *
 * @param {{ ileZostalo: number|string|null, powiadomionoPrzy: number|string|null, dataPowiadomienia: string }} state
 * @param {number} newStock
 * @param {Date} [now=new Date()]
 * @returns {{ type: 'baseline'|'increase'|'threshold'|'daily_ping'|'none', threshold: number|null, oldStock: number|null, updatePayload: object }}
 */
export function evaluateStockChange(state, newStock, now = new Date()) {
  const oldStock = parseStockNumber(state.ileZostalo);
  const oldNotified = parseStockNumber(state.powiadomionoPrzy);
  const oldDate = (state.dataPowiadomienia || '').trim();
  const nowFormatted = formatDate(now);
  const updatePayload = { ileZostalo: newStock };

  if (oldStock === null) {
    return { type: 'baseline', threshold: null, oldStock: null, updatePayload };
  }

  if (newStock > oldStock) {
    if (oldStock < 10) {
      updatePayload.powiadomionoPrzy = newStock;
      updatePayload.dataPowiadomienia = nowFormatted;
      return { type: 'increase', threshold: null, oldStock, updatePayload };
    }
    return { type: 'none', threshold: null, oldStock, updatePayload };
  }

  if (newStock <= oldStock) {
    const threshold = getThresholdToAlert(newStock, oldStock, oldNotified);
    if (threshold !== null) {
      updatePayload.powiadomionoPrzy = newStock;
      updatePayload.dataPowiadomienia = nowFormatted;
      return { type: 'threshold', threshold, oldStock, updatePayload };
    }
  }

  if (shouldSendDailyPing(newStock, oldDate, now)) {
    updatePayload.powiadomionoPrzy = newStock;
    updatePayload.dataPowiadomienia = nowFormatted;
    return { type: 'daily_ping', threshold: null, oldStock, updatePayload };
  }

  return { type: 'none', threshold: null, oldStock, updatePayload };
}

function buildUpdatePayloadFromDecisions(decisions, isMulti, failedKeys = new Set()) {
  if (!isMulti) {
    const d = decisions[0];
    const key = (d.size || '').toLowerCase();
    const failed = failedKeys.has(key);
    const effectiveNotified = failed
      ? d.oldNotified
      : (d.updatePayload.powiadomionoPrzy ?? d.oldNotified);
    const effectiveDate = failed
      ? d.oldDate
      : (d.updatePayload.dataPowiadomienia ?? d.oldDate);

    return {
      ileZostalo: d.newStock,
      powiadomionoPrzy: effectiveNotified !== null && effectiveNotified !== undefined ? effectiveNotified : '',
      dataPowiadomienia: effectiveDate || '',
    };
  }

  const dParts = [];
  const eParts = [];
  const fParts = [];

  for (const d of decisions) {
    const label = String(d.size || '');
    const key = label.toLowerCase();
    const failed = failedKeys.has(key);

    dParts.push(`${label} - ${d.newStock}`);

    const effectiveNotified = failed
      ? d.oldNotified
      : (d.updatePayload.powiadomionoPrzy ?? d.oldNotified);
    if (effectiveNotified !== null && effectiveNotified !== undefined) {
      eParts.push(`${label} - ${effectiveNotified}`);
    }

    const effectiveDate = failed
      ? d.oldDate
      : (d.updatePayload.dataPowiadomienia ?? d.oldDate);
    if (effectiveDate) {
      fParts.push(`${label} - ${effectiveDate}`);
    }
  }

  return {
    ileZostalo: dParts.join('; '),
    powiadomionoPrzy: eParts.join('; '),
    dataPowiadomienia: fParts.join('; '),
  };
}

/**
 * Wylicza decyzje powiadomień oraz docelowe wartości kolumn D, E, F dla jednego lub wielu rozmiarów.
 * - Gdy `items.length === 1`: format skalarny (sama liczba/data bez nazwy rozmiaru).
 * - Gdy `items.length > 1`: format "ROZMIAR - WARTOŚĆ; ..." wyłącznie dla wybranych w `items` rozmiarów.
 *
 * @param {{ rozmiar?: string, ileZostalo?: string|number|null, powiadomionoPrzy?: string|number|null, dataPowiadomienia?: string }} product
 * @param {Array<{ size: string|null, stock: number }>} items
 * @param {Date} [now=new Date()]
 */
export function evaluateStockItems(product, items, now = new Date()) {
  const stockField = parseSizeField(product.ileZostalo, parseStockNumber, NUMERIC_ENTRY_FALLBACK);
  const notifiedField = parseSizeField(product.powiadomionoPrzy, parseStockNumber, NUMERIC_ENTRY_FALLBACK);
  const dateField = parseSizeField(product.dataPowiadomienia, parseDateValue, DATE_ENTRY_FALLBACK);

  const isMulti = items.length > 1;
  const alerts = [];
  const decisions = [];

  if (!isMulti) {
    const item = items[0];
    const key = item.size ? item.size.toLowerCase() : null;
    const oldStock = (key ? stockField.map.get(key)?.value : undefined) ?? stockField.scalar;
    const oldNotified = (key ? notifiedField.map.get(key)?.value : undefined) ?? notifiedField.scalar;
    const oldDate = (key ? dateField.map.get(key)?.value : undefined) ?? dateField.scalar ?? '';

    const decision = evaluateStockChange(
      { ileZostalo: oldStock, powiadomionoPrzy: oldNotified, dataPowiadomienia: oldDate },
      item.stock,
      now
    );

    decisions.push({
      size: item.size || '',
      newStock: item.stock,
      oldNotified,
      oldDate,
      ...decision,
    });

    if (decision.type === 'increase' || decision.type === 'threshold' || decision.type === 'daily_ping') {
      alerts.push({
        type: decision.type,
        size: item.size || product.rozmiar || '',
        decisionKey: (item.size || '').toLowerCase(),
        oldStock: decision.oldStock,
        newStock: item.stock,
        threshold: decision.threshold,
      });
    }

    return {
      alerts,
      decisions,
      isMulti: false,
      updatePayload: buildUpdatePayloadFromDecisions(decisions, false),
    };
  }

  for (const item of items) {
    const label = String(item.size || '');
    const key = label.toLowerCase();
    const oldStock = stockField.map.get(key)?.value ?? null;
    const oldNotified = notifiedField.map.get(key)?.value ?? null;
    const oldDate = dateField.map.get(key)?.value ?? '';

    const decision = evaluateStockChange(
      { ileZostalo: oldStock, powiadomionoPrzy: oldNotified, dataPowiadomienia: oldDate },
      item.stock,
      now
    );

    decisions.push({
      size: label,
      newStock: item.stock,
      oldNotified,
      oldDate,
      ...decision,
    });

    if (decision.type === 'increase' || decision.type === 'threshold' || decision.type === 'daily_ping') {
      alerts.push({
        type: decision.type,
        size: label,
        decisionKey: key,
        oldStock: decision.oldStock,
        newStock: item.stock,
        threshold: decision.threshold,
      });
    }
  }

  return {
    alerts,
    decisions,
    isMulti: true,
    updatePayload: buildUpdatePayloadFromDecisions(decisions, true),
  };
}

// =============================================================================
// Main
// =============================================================================

async function main() {
  const isDryRun = process.argv.includes('--dry-run');

  console.log('=== Stock Checker — Start ===');
  console.log(`Data: ${new Date().toLocaleString('pl-PL', { timeZone: 'Europe/Warsaw' })}`);
  if (isDryRun) {
    console.log('🔍 [TRYB DRY-RUN — symulacja bez zapisu do Google Sheets i bez wysyłki powiadomień Discord]');
  }
  console.log('');

  let products;
  try {
    products = await getProducts();
    console.log(`Znaleziono ${products.length} produktów do sprawdzenia w zakładce 'Produkty'.`);
  } catch (err) {
    console.error(`Błąd odczytu Google Sheets: ${err.message}`);
    process.exit(1);
  }

  if (products.length === 0) {
    console.log('Brak produktów w arkuszu — kończę.');
    return;
  }

  const stats = {
    total: products.length,
    checked: 0,
    alerts: 0,
    blocked: 0,
    errors: 0,
  };

  for (const product of products) {
    let hostname = '';
    try {
      hostname = new URL(product.url).hostname.replace(/^www\./, '');
    } catch {}

    console.log(`\n[${product.nazwa}] (${hostname})`);
    console.log(`  URL: ${product.url}`);
    if (product.rozmiar) {
      console.log(`  Rozmiar: ${product.rozmiar}`);
    }
    console.log(`  Poprzednia ilość: ${product.ileZostalo || 'brak (pierwsze sprawdzenie)'}`);

    // ── Scrapowanie ──────────────────────────────────────────────────────────
    const result = await scrapeStock(product.url, { size: product.rozmiar });

    // Obsługa blokady antybotowej
    if (result.blocked) {
      console.warn(`  ⚠ Strona zablokowana przez zabezpieczenia antybotowe (${result.error}) — pomijam`);
      stats.blocked++;
      continue;
    }

    const items = result.items?.length > 0
      ? result.items
      : result.stock !== null
        ? [{ size: null, stock: result.stock }]
        : [];

    // Obsługa błędu scrapowania
    if (result.error || items.length === 0) {
      const errMsg = result.error || 'Nie znaleziono ilości na stronie';
      console.error(`  ✗ Błąd: ${errMsg}`);
      stats.errors++;

      if (!isDryRun) {
        try {
          const newCount = await incrementErrorCount(product.row, product.bledyZRzedu);
          if (newCount >= ERROR_ALERT_THRESHOLD && newCount % ERROR_ALERT_THRESHOLD === 0) {
            await sendErrorAlert(product, newCount, errMsg);
          }
        } catch (sheetErr) {
          console.error(`  ✗ Błąd zapisu licznika: ${sheetErr.message}`);
        }
      } else {
        console.log(`  [DRY-RUN] incrementErrorCount(${product.bledyZRzedu + 1})`);
      }
      continue;
    }

    stats.checked++;
    const evaluation = evaluateStockItems(product, items);
    console.log(`  Aktualna ilość: ${evaluation.updatePayload.ileZostalo}`);

    for (const d of evaluation.decisions) {
      const prefix = d.size ? `[${d.size}] ` : '';
      if (d.type === 'baseline') {
        console.log(`  📝 ${prefix}Pierwsze sprawdzenie — zapisuję baseline bez alertu.`);
      } else if (d.type === 'increase') {
        console.log(`  📈 ${prefix}Stan wzrósł! (${d.oldStock} → ${d.newStock})`);
      } else if (d.type === 'threshold') {
        console.log(`  🚨 ${prefix}Ilość (${d.newStock}) poniżej progu ${d.threshold}!`);
      } else if (d.type === 'daily_ping') {
        console.log(`  🔔 ${prefix}Codzienny ping — ${d.newStock} egz. < 10, minęło >= 24h`);
      } else if (d.newStock < d.oldStock) {
        console.log(`  — ${prefix}Spadek (${d.oldStock} → ${d.newStock}), brak nowego progu do ogłoszenia.`);
      } else {
        console.log(`  — ${prefix}Bez zmian wymagających powiadomienia.`);
      }
    }

    const failedAlertKeys = new Set();

    for (const alert of evaluation.alerts) {
      const productForDiscord = alert.size ? { ...product, rozmiar: alert.size } : product;

      if (!isDryRun) {
        let sent = false;
        if (alert.type === 'increase') {
          sent = await sendStockIncrease(productForDiscord, alert.oldStock, alert.newStock, result.ogImage);
        } else if (alert.type === 'threshold') {
          sent = await sendThresholdAlert(productForDiscord, alert.newStock, alert.threshold, result.ogImage);
        } else if (alert.type === 'daily_ping') {
          sent = await sendDailyPing(productForDiscord, alert.newStock, result.ogImage);
        }

        if (sent) {
          stats.alerts++;
        } else {
          failedAlertKeys.add(alert.decisionKey);
        }
      } else {
        stats.alerts++;
        console.log(`  [DRY-RUN] Alert (${alert.type}, rozmiar="${alert.size || '-'}", ilość=${alert.newStock})`);
      }
    }

    const finalUpdatePayload =
      failedAlertKeys.size > 0
        ? buildUpdatePayloadFromDecisions(evaluation.decisions, evaluation.isMulti, failedAlertKeys)
        : evaluation.updatePayload;

    // ── Zapis do Sheets ──────────────────────────────────────────────────────
    if (!isDryRun) {
      try {
        await updateStock(product.row, finalUpdatePayload);
        console.log(`  ✓ Arkusz zaktualizowany`);
      } catch (err) {
        console.error(`  ✗ Błąd zapisu do Sheets: ${err.message}`);
        stats.errors++;
      }
    } else {
      console.log(`  [DRY-RUN] Zapis: ${JSON.stringify(finalUpdatePayload)}`);
    }

    // Krótka przerwa między produktami
    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  // ── Podsumowanie ─────────────────────────────────────────────────────────
  console.log('\n=== Podsumowanie ===');
  console.log(`Sprawdzono:  ${stats.checked}/${stats.total}`);
  console.log(`Alerty:      ${stats.alerts}`);
  if (stats.blocked > 0) console.log(`Zablokowane: ${stats.blocked}`);
  if (stats.errors > 0) console.log(`Błędy:       ${stats.errors}`);

  if (!isDryRun) {
    await sendSummary(stats);
  }

  console.log('\n=== Stock Checker — Koniec ===');
}

// Uruchom tylko gdy to punkt wejścia (nie import)
const isEntrypoint =
  process.argv[1] &&
  import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;

if (isEntrypoint) {
  main().catch((err) => {
    console.error('Krytyczny błąd:', err);
    process.exit(1);
  });
}