// =============================================================================
// tests/notification.test.js — Testy logiki progów, spadków poniżej 10, wzrostu i kolumn
// =============================================================================

import assert from 'node:assert/strict';
import { COLUMNS, formatDate } from '../src/sheets.js';
import {
  ALERT_THRESHOLDS,
  parsePolishDate,
  parseSizeField,
  parseStockNumber,
  getThresholdToAlert,
  shouldAlertLowStockDrop,
  evaluateStockChange,
  evaluateStockItems,
} from '../src/index.js';

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    console.log(`  ✓ ${name}`);
    passed++;
  } catch (err) {
    console.error(`  ✗ ${name}`);
    console.error(`    ${err.message}`);
    failed++;
  }
}

// =============================================================================
// Układ kolumn w Google Sheets (A–G)
// =============================================================================

console.log('\n--- COLUMNS (układ arkusza) ---');

test('kolumny A–H mają poprawne indeksy', () => {
  assert.deepEqual(COLUMNS, {
    NAZWA: 0,              // A
    URL: 1,                // B
    ROZMIAR: 2,            // C
    ILE_POZOSTALO: 3,      // D
    POWIADOMIONO_PRZY: 4,  // E
    DATA_POWIADOMIENIA: 5, // F
    DATA_SPRAWDZENIA: 6,   // G
    BLEDY_Z_RZEDU: 7,      // H
  });
});

// =============================================================================
// Progi 100 / 50 / 10 i baseline
// =============================================================================

console.log('\n--- Progi i pierwsza kontrola ---');

test('pierwsze sprawdzenie zapisuje baseline bez alertu', () => {
  const res = evaluateStockChange(
    { ileZostalo: null, powiadomionoPrzy: null, dataPowiadomienia: '' },
    52,
    new Date('2026-12-01T10:00:00Z')
  );
  assert.equal(res.type, 'baseline');
  assert.deepEqual(res.updatePayload, { ileZostalo: 52 });
});

test('spadek poniżej 100, 50, 10 i 1 (wyprzedane) powiadamia dokładnie raz na każdy próg', () => {
  assert.deepEqual(ALERT_THRESHOLDS, [1, 10, 50, 100]);

  const t1 = new Date('2026-12-01T10:00:00Z');
  // 105 -> 99: alert < 100
  const r1 = evaluateStockChange(
    { ileZostalo: 105, powiadomionoPrzy: null, dataPowiadomienia: '' },
    99,
    t1
  );
  assert.equal(r1.type, 'threshold');
  assert.equal(r1.threshold, 100);
  assert.equal(r1.updatePayload.powiadomionoPrzy, 99);

  // 99 -> 80: brak powtórnego alertu < 100
  const r2 = evaluateStockChange(
    { ileZostalo: 99, powiadomionoPrzy: 99, dataPowiadomienia: formatDate(t1) },
    80,
    new Date('2026-12-01T11:00:00Z')
  );
  assert.equal(r2.type, 'none');

  // 80 -> 49: alert < 50
  const t3 = new Date('2026-12-01T12:00:00Z');
  const r3 = evaluateStockChange(
    { ileZostalo: 80, powiadomionoPrzy: 99, dataPowiadomienia: formatDate(t1) },
    49,
    t3
  );
  assert.equal(r3.type, 'threshold');
  assert.equal(r3.threshold, 50);
  assert.equal(r3.updatePayload.powiadomionoPrzy, 49);

  // 49 -> 9: alert < 10 (próg ma pierwszeństwo przed alertem o spadku poniżej 10)
  const t4 = new Date('2026-12-01T13:00:00Z');
  const r4 = evaluateStockChange(
    { ileZostalo: 49, powiadomionoPrzy: 49, dataPowiadomienia: formatDate(t3) },
    9,
    t4
  );
  assert.equal(r4.type, 'threshold');
  assert.equal(r4.threshold, 10);
  assert.equal(r4.updatePayload.powiadomionoPrzy, 9);
});

test('przeskok z >100 od razu na <50 lub <10 wybiera najniższy przekroczony próg', () => {
  assert.equal(getThresholdToAlert(40, 120, null), 50);
  assert.equal(getThresholdToAlert(8, 120, null), 10);
});

test('start poniżej 100 (np. 52 egz.) nie wywołuje fałszywego alertu <100 przy 52 -> 51', () => {
  const res51 = evaluateStockChange(
    { ileZostalo: 52, powiadomionoPrzy: null, dataPowiadomienia: '' },
    51,
    new Date('2026-12-01T10:00:00Z')
  );
  assert.equal(res51.type, 'none');

  const res49 = evaluateStockChange(
    { ileZostalo: 51, powiadomionoPrzy: null, dataPowiadomienia: '' },
    49,
    new Date('2026-12-01T11:00:00Z')
  );
  assert.equal(res49.type, 'threshold');
  assert.equal(res49.threshold, 50);
});

// =============================================================================
// Spadki poniżej 10 (alert przy każdym spadku, bez codziennego pingu)
// =============================================================================

console.log('\n--- Spadki poniżej 10 ---');

test('wysyła alert przy każdym spadku, gdy ilość jest już poniżej 10', () => {
  const t1 = new Date('2026-12-01T10:00:00Z');
  const first = evaluateStockChange(
    { ileZostalo: 8, powiadomionoPrzy: 8, dataPowiadomienia: formatDate(t1) },
    7,
    new Date('2026-12-01T11:00:00Z')
  );
  assert.equal(first.type, 'low_stock_drop');
  assert.equal(first.oldStock, 8);
  assert.equal(first.updatePayload.ileZostalo, 7);
  assert.equal(first.updatePayload.powiadomionoPrzy, 7);
  assert.equal(first.updatePayload.dataPowiadomienia, formatDate(new Date('2026-12-01T11:00:00Z')));

  // Kolejny spadek godzinę później (7 -> 5, o więcej niż 1) też powiadamia
  const second = evaluateStockChange(
    { ileZostalo: 7, powiadomionoPrzy: 7, dataPowiadomienia: first.updatePayload.dataPowiadomienia },
    5,
    new Date('2026-12-01T12:00:00Z')
  );
  assert.equal(second.type, 'low_stock_drop');
  assert.equal(second.updatePayload.powiadomionoPrzy, 5);
});

test('nie wysyła żadnego alertu gdy ilość poniżej 10 się nie zmienia (nawet po wielu dniach)', () => {
  const lastNotif = new Date('2026-12-01T10:00:00Z');
  const after72h = new Date(lastNotif.getTime() + 72 * 60 * 60 * 1000);

  const res = evaluateStockChange(
    { ileZostalo: 8, powiadomionoPrzy: 8, dataPowiadomienia: formatDate(lastNotif) },
    8,
    after72h
  );
  assert.equal(res.type, 'none');
  assert.deepEqual(res.updatePayload, { ileZostalo: 8 });
});

test('przejście przez próg 10 i wyprzedanie nadal używają alertów progowych, a nie alertu o spadku', () => {
  const crossing = evaluateStockChange(
    { ileZostalo: 12, powiadomionoPrzy: 12, dataPowiadomienia: '' },
    8,
    new Date('2026-12-01T10:00:00Z')
  );
  assert.equal(crossing.type, 'threshold');
  assert.equal(crossing.threshold, 10);

  const soldOut = evaluateStockChange(
    { ileZostalo: 3, powiadomionoPrzy: 3, dataPowiadomienia: '' },
    0,
    new Date('2026-12-01T10:00:00Z')
  );
  assert.equal(soldOut.type, 'threshold');
  assert.equal(soldOut.threshold, 1);
});

test('spadek przy ilości >= 10 nie wywołuje alertu o spadku poniżej 10', () => {
  assert.equal(shouldAlertLowStockDrop(14, 15), false);
  assert.equal(shouldAlertLowStockDrop(10, 11), false);
  assert.equal(shouldAlertLowStockDrop(9, 10), true);
  assert.equal(shouldAlertLowStockDrop(5, 5), false);
  assert.equal(shouldAlertLowStockDrop(6, 5), false);
  assert.equal(shouldAlertLowStockDrop(0, 3), false);
});

test('parsePolishDate obsługuje standardowy format z formatDate', () => {
  const sample = formatDate(new Date('2026-12-01T10:15:00Z'));
  assert.ok(parsePolishDate(sample) !== null);
  assert.equal(parsePolishDate('niepoprawna-data'), null);
});

// =============================================================================
// Wzrost ilości
// =============================================================================

console.log('\n--- Wzrost ilości ---');

test('powiadamia przy wzroście wyłącznie gdy poprzednia ilość była poniżej 10', () => {
  const t1 = new Date('2026-12-01T10:00:00Z');
  const inc1 = evaluateStockChange(
    { ileZostalo: 8, powiadomionoPrzy: 8, dataPowiadomienia: '30.11.2026, 09:00' },
    9,
    t1
  );
  assert.equal(inc1.type, 'increase');
  assert.equal(inc1.updatePayload.powiadomionoPrzy, 9);
  assert.equal(inc1.updatePayload.dataPowiadomienia, formatDate(t1));

  // Wzrost z 9 (< 10) na 105 wysyła alert i pozwala później znów wyłapać spadek < 100
  const t2 = new Date('2026-12-01T11:00:00Z');
  const inc2 = evaluateStockChange(
    { ileZostalo: 9, powiadomionoPrzy: 9, dataPowiadomienia: formatDate(t1) },
    105,
    t2
  );
  assert.equal(inc2.type, 'increase');
  assert.equal(inc2.updatePayload.powiadomionoPrzy, 105);

  const dropAgain = evaluateStockChange(
    { ileZostalo: 105, powiadomionoPrzy: 105, dataPowiadomienia: formatDate(t2) },
    99,
    new Date('2026-12-01T12:00:00Z')
  );
  assert.equal(dropAgain.type, 'threshold');
  assert.equal(dropAgain.threshold, 100);
});

test('nie powiadamia przy wzroście gdy poprzednia ilość była >= 10, ale zachowuje poprawne progi przy kolejnym spadku', () => {
  const t1 = new Date('2026-12-01T10:00:00Z');
  const silent10 = evaluateStockChange(
    { ileZostalo: 10, powiadomionoPrzy: 10, dataPowiadomienia: '30.11.2026, 09:00' },
    15,
    t1
  );
  assert.equal(silent10.type, 'none');
  assert.deepEqual(silent10.updatePayload, { ileZostalo: 15 });

  // Cichy wzrost 45 -> 60 (bez alertu), potem spadek 60 -> 49 nadal łapie próg < 50
  const silent45 = evaluateStockChange(
    { ileZostalo: 45, powiadomionoPrzy: 45, dataPowiadomienia: '30.11.2026, 09:00' },
    60,
    t1
  );
  assert.equal(silent45.type, 'none');

  const dropAfterSilent = evaluateStockChange(
    { ileZostalo: 60, powiadomionoPrzy: 45, dataPowiadomienia: '30.11.2026, 09:00' },
    49,
    new Date('2026-12-01T11:00:00Z')
  );
  assert.equal(dropAfterSilent.type, 'threshold');
  assert.equal(dropAfterSilent.threshold, 50);

  // Wahanie wewnątrz pasma (45 -> 48 -> 44) nie spamuje progiem < 50
  const dropInsideBand = evaluateStockChange(
    { ileZostalo: 48, powiadomionoPrzy: 45, dataPowiadomienia: '30.11.2026, 09:00' },
    44,
    new Date('2026-12-01T11:00:00Z')
  );
  assert.equal(dropInsideBand.type, 'none');
});

// =============================================================================
// Tryb wielorozmiarowy ("L - 5; XL - 3") i pojedynczy
// =============================================================================

console.log('\n--- Tryb wielu rozmiarów i format D/E/F ---');

test('dla jednego rozmiaru zapisuje samą liczbę i datę bez nazwy rozmiaru', () => {
  const t1 = new Date('2026-12-01T10:00:00Z');
  const res = evaluateStockItems(
    { rozmiar: 'S/M', ileZostalo: '105', powiadomionoPrzy: '', dataPowiadomienia: '' },
    [{ size: 'S/M', stock: 99 }],
    t1
  );
  assert.equal(res.alerts.length, 1);
  assert.equal(res.alerts[0].type, 'threshold');
  assert.equal(res.alerts[0].threshold, 100);
  assert.equal(res.alerts[0].size, 'S/M');
  assert.deepEqual(res.updatePayload, {
    ileZostalo: 99,
    powiadomionoPrzy: 99,
    dataPowiadomienia: formatDate(t1),
  });
});

test('dla kilku rozmiarów formatuje kolumny D, E, F jako "ROZMIAR - WARTOŚĆ; ..." i wysyła osobne alerty', () => {
  const t0 = new Date('2026-11-30T10:00:00Z');
  const t1 = new Date('2026-12-01T10:00:00Z');
  const t2 = new Date('2026-12-01T11:00:00Z');

  // 1. Baseline wielu rozmiarów
  const base = evaluateStockItems(
    { rozmiar: 'L, XL', ileZostalo: '', powiadomionoPrzy: '', dataPowiadomienia: '' },
    [
      { size: 'L', stock: 12 },
      { size: 'XL', stock: 3 },
    ],
    t0
  );
  assert.equal(base.alerts.length, 0);
  assert.deepEqual(base.updatePayload, {
    ileZostalo: 'L - 12; XL - 3',
    powiadomionoPrzy: '',
    dataPowiadomienia: '',
  });

  // 2. L spada < 10 (alert), XL rośnie 3 -> 5 (osobny alert wzrostu)
  const step2 = evaluateStockItems(
    { rozmiar: 'L, XL', ...base.updatePayload },
    [
      { size: 'L', stock: 8 },
      { size: 'XL', stock: 5 },
    ],
    t1
  );
  assert.equal(step2.alerts.length, 2);
  assert.deepEqual(
    step2.alerts.map((a) => ({ type: a.type, size: a.size, newStock: a.newStock, threshold: a.threshold })),
    [
      { type: 'threshold', size: 'L', newStock: 8, threshold: 10 },
      { type: 'increase', size: 'XL', newStock: 5, threshold: null },
    ]
  );
  assert.deepEqual(step2.updatePayload, {
    ileZostalo: 'L - 8; XL - 5',
    powiadomionoPrzy: 'L - 8; XL - 5',
    dataPowiadomienia: `L - ${formatDate(t1)}; XL - ${formatDate(t1)}`,
  });

  // 3. Po godzinie spada tylko L (8 -> 5): alert o spadku poniżej 10 tylko dla L, E i F dla XL bez zmian
  const step3 = evaluateStockItems(
    { rozmiar: 'L, XL', ...step2.updatePayload },
    [
      { size: 'L', stock: 5 },
      { size: 'XL', stock: 5 },
    ],
    t2
  );
  assert.deepEqual(
    step3.alerts.map((a) => ({ type: a.type, size: a.size, oldStock: a.oldStock, newStock: a.newStock })),
    [{ type: 'low_stock_drop', size: 'L', oldStock: 8, newStock: 5 }]
  );
  assert.deepEqual(step3.updatePayload, {
    ileZostalo: 'L - 5; XL - 5',
    powiadomionoPrzy: 'L - 5; XL - 5',
    dataPowiadomienia: `L - ${formatDate(t2)}; XL - ${formatDate(t1)}`,
  });
});

test('zapisuje w D, E, F tylko aktualnie wybrane rozmiary i obsługuje przejście z wielu na jeden', () => {
  const t1 = new Date('2026-12-01T10:00:00Z');
  const d1 = formatDate(t1);

  // Zmiana w kolumnie C z "L, XL" na "L, M" (XL usunięte, M nowe)
  const narrowedMulti = evaluateStockItems(
    {
      rozmiar: 'L, M',
      ileZostalo: 'L - 5; XL - 3',
      powiadomionoPrzy: 'L - 8; XL - 3',
      dataPowiadomienia: `L - ${d1}; XL - ${d1}`,
    },
    [
      { size: 'L', stock: 5 },
      { size: 'M', stock: 20 },
    ],
    new Date('2026-12-01T11:00:00Z')
  );
  assert.deepEqual(narrowedMulti.updatePayload, {
    ileZostalo: 'L - 5; M - 20',
    powiadomionoPrzy: 'L - 8',
    dataPowiadomienia: `L - ${d1}`,
  });

  // Zmiana z wielu rozmiarów na pojedynczy ("L") przenosi jego historię i usuwa prefiks
  const single = evaluateStockItems(
    {
      rozmiar: 'L',
      ileZostalo: 'L - 5; XL - 3',
      powiadomionoPrzy: 'L - 8; XL - 3',
      dataPowiadomienia: `L - ${d1}; XL - ${d1}`,
    },
    [{ size: 'L', stock: 5 }],
    new Date('2026-12-01T11:00:00Z')
  );
  assert.equal(single.alerts.length, 0);
  assert.deepEqual(single.updatePayload, {
    ileZostalo: 5,
    powiadomionoPrzy: 8,
    dataPowiadomienia: d1,
  });
});

test('parseSizeField poprawnie rozdziela rozmiary zawierające myślnik (np. 34-36)', () => {
  const parsed = parseSizeField('34-36 - 5; 38-40 - 12', parseStockNumber);
  assert.equal(parsed.scalar, null);
  assert.equal(parsed.map.get('34-36')?.value, 5);
  assert.equal(parsed.map.get('38-40')?.value, 12);
});

// =============================================================================
// Podsumowanie
// =============================================================================

console.log(`\n=== Wyniki: ${passed} ✓, ${failed} ✗ ===\n`);
if (failed > 0) process.exit(1);
