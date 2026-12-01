// =============================================================================
// sheets.js — Google Sheets API: odczyt produktów + zapis wyników
// =============================================================================

import { google } from 'googleapis';

export const COLUMNS = {
  NAZWA: 0,              // A — nazwa produktu
  URL: 1,                // B — link do produktu
  ROZMIAR: 2,            // C — rozmiar (opcjonalny, np. "S/M" lub "S/M, L/XL")
  ILE_POZOSTALO: 3,      // D — aktualna ilość
  POWIADOMIONO_PRZY: 4,  // E — ilość przy której wysłano ostatni alert
  DATA_POWIADOMIENIA: 5, // F — timestamp ostatniego alertu
  DATA_SPRAWDZENIA: 6,   // G — timestamp ostatniego sprawdzenia
  BLEDY_Z_RZEDU: 7,      // H — licznik błędów scrapowania
};

// =============================================================================
// Auth
// =============================================================================

function getAuth() {
  let privateKey = process.env.GOOGLE_PRIVATE_KEY || '';
  if (privateKey.startsWith('"') && privateKey.endsWith('"')) {
    privateKey = privateKey.slice(1, -1);
  }
  privateKey = privateKey.replace(/\\n/g, '\n');

  return new google.auth.GoogleAuth({
    credentials: {
      client_email: process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL,
      private_key: privateKey,
    },
    scopes: ['https://www.googleapis.com/auth/spreadsheets'],
  });
}

async function getSheetsClient() {
  const auth = getAuth();
  return google.sheets({ version: 'v4', auth });
}

// =============================================================================
// Odczyt produktów
// =============================================================================

export async function getProducts() {
  const sheets = await getSheetsClient();
  const spreadsheetId = process.env.SPREADSHEET_ID;

  let response;
  try {
    response = await sheets.spreadsheets.values.get({
      spreadsheetId,
      range: 'Produkty!A2:H1000',
    });
  } catch (err) {
    console.warn(`  ⚠ Próba pobrania z 'Produkty!' nieudana, spadek do starej metody (Arkusz1).`);
    response = await sheets.spreadsheets.values.get({
      spreadsheetId,
      range: 'A2:H1000',
    });
  }

  const rows = response.data.values || [];

  return rows
    .map((row, index) => ({
      row: index + 2,
      nazwa: (row[COLUMNS.NAZWA] || '').trim(),
      url: (row[COLUMNS.URL] || '').trim(),
      rozmiar: (row[COLUMNS.ROZMIAR] || '').trim(),
      ileZostalo: cleanCellString(row[COLUMNS.ILE_POZOSTALO]),
      powiadomionoPrzy: cleanCellString(row[COLUMNS.POWIADOMIONO_PRZY]),
      dataPowiadomienia: cleanCellString(row[COLUMNS.DATA_POWIADOMIENIA]),
      dataSprawdzenia: cleanCellString(row[COLUMNS.DATA_SPRAWDZENIA]),
      bledyZRzedu: parseInt(row[COLUMNS.BLEDY_Z_RZEDU], 10) || 0,
    }))
    .filter((p) => p.nazwa && p.url);
}

function cleanCellString(val) {
  if (val === undefined || val === null) return '';
  return String(val).trim();
}

// =============================================================================
// Zapis wyników
// =============================================================================

/**
 * Zapisuje aktualną ilość i opcjonalnie dane powiadomienia.
 * Resetuje licznik błędów do 0.
 *
 * @param {number} row - Numer wiersza w arkuszu (od 2)
 * @param {{ ileZostalo: number, powiadomionoPrzy?: number, dataPowiadomienia?: string }} updates
 */
export async function updateStock(row, updates) {
  const sheets = await getSheetsClient();
  const spreadsheetId = process.env.SPREADSHEET_ID;

  const now = formatDate(new Date());
  const prefix = 'Produkty!';

  const data = [
    { range: `${prefix}D${row}`, values: [[updates.ileZostalo]] },
    { range: `${prefix}G${row}`, values: [[now]] },
    { range: `${prefix}H${row}`, values: [[0]] }, // reset błędów
  ];

  if (updates.powiadomionoPrzy !== undefined) {
    data.push({ range: `${prefix}E${row}`, values: [[updates.powiadomionoPrzy]] });
  }
  if (updates.dataPowiadomienia !== undefined) {
    data.push({ range: `${prefix}F${row}`, values: [[updates.dataPowiadomienia]] });
  }

  await sheets.spreadsheets.values.batchUpdate({
    spreadsheetId,
    requestBody: {
      valueInputOption: 'USER_ENTERED',
      data,
    },
  });
}

/**
 * Inkrementuje licznik błędów i zapisuje datę sprawdzenia.
 *
 * @param {number} row
 * @param {number} currentCount
 * @returns {Promise<number>} Nowy licznik
 */
export async function incrementErrorCount(row, currentCount) {
  const sheets = await getSheetsClient();
  const spreadsheetId = process.env.SPREADSHEET_ID;

  const newCount = currentCount + 1;
  const now = formatDate(new Date());
  const prefix = 'Produkty!';

  await sheets.spreadsheets.values.batchUpdate({
    spreadsheetId,
    requestBody: {
      valueInputOption: 'USER_ENTERED',
      data: [
        { range: `${prefix}G${row}`, values: [[now]] },
        { range: `${prefix}H${row}`, values: [[newCount]] },
      ],
    },
  });

  return newCount;
}

// =============================================================================
// Helpers
// =============================================================================

export function formatDate(date) {
  return date.toLocaleString('pl-PL', {
    timeZone: 'Europe/Warsaw',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}
