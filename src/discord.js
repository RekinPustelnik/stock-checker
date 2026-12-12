// =============================================================================
// discord.js — Powiadomienia na Discord przez webhook
// =============================================================================

function getWebhookUrl() {
  return process.env.DISCORD_WEBHOOK_URL;
}

function getDomain(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

function buildAuthor(url) {
  const domain = getDomain(url);
  if (!domain) return undefined;
  return {
    name: domain,
    icon_url: `https://www.google.com/s2/favicons?domain=${domain}&sz=64`,
    url,
  };
}

function buildButtons(productUrl) {
  const components = [
    {
      type: 2, // BUTTON
      style: 5, // LINK
      label: '🛒 Przejdź do oferty',
      url: productUrl,
    },
  ];

  if (process.env.SPREADSHEET_ID) {
    components.push({
      type: 2,
      style: 5,
      label: '📊 Otwórz Arkusz',
      url: `https://docs.google.com/spreadsheets/d/${process.env.SPREADSHEET_ID}`,
    });
  }

  return [{ type: 1, components }]; // ACTION_ROW
}

async function sendWebhook(payload) {
  const webhookUrl = getWebhookUrl();
  if (!webhookUrl) {
    console.warn('  ⚠ Brak DISCORD_WEBHOOK_URL — pomijam powiadomienie');
    return false;
  }

  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const response = await fetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      if (response.status === 429 && attempt === 1) {
        const retryAfterSec = Number(response.headers.get('retry-after')) || 2;
        await new Promise((resolve) => setTimeout(resolve, retryAfterSec * 1000));
        continue;
      }

      if (!response.ok) {
        console.error(`  ✗ Discord webhook HTTP ${response.status}`);
        return false;
      }

      console.log('  ✓ Powiadomienie Discord wysłane');
      return true;
    } catch (err) {
      console.error(`  ✗ Błąd Discord webhook: ${err.message}`);
      return false;
    }
  }

  return false;
}

function withOptionalSizeField(fields, product) {
  if (product.rozmiar) {
    return [...fields, { name: '📏 Rozmiar', value: product.rozmiar, inline: true }];
  }
  return fields;
}

// =============================================================================
// 1. Alert przy przekroczeniu progu (jednorazowy: 100 / 50 / 10 / 1)
// =============================================================================

/**
 * @param {object} product
 * @param {number} newStock
 * @param {number} threshold - Próg który właśnie przekroczono (100, 50, 10 lub 1)
 * @param {string|null} ogImage
 * @returns {Promise<boolean>}
 */
export async function sendThresholdAlert(product, newStock, threshold, ogImage) {
  const soldOut = newStock <= 0;

  const fields = soldOut
    ? [{ name: '📦 Aktualna ilość', value: '**0 egz.**', inline: true }]
    : [
        { name: '📦 Aktualna ilość', value: `**${newStock} egz.**`, inline: true },
        { name: '🚨 Przekroczony próg', value: `< ${threshold} egz.`, inline: true },
      ];

  const embed = {
    title: soldOut ? '❌ Wyprzedane!' : `⚠️ Zostało mniej niż ${threshold} egz.!`,
    description: `**[${product.nazwa}](${product.url})**`,
    color: soldOut
      ? 0xb71c1c
      : threshold <= 10 ? 0xff0000 : threshold <= 50 ? 0xff9800 : 0xffc107,
    fields: withOptionalSizeField(fields, product),
    footer: { text: 'Stock Checker' },
    timestamp: new Date().toISOString(),
  };

  if (ogImage) embed.thumbnail = { url: ogImage };
  embed.author = buildAuthor(product.url);

  return sendWebhook({ embeds: [embed], components: buildButtons(product.url) });
}

// =============================================================================
// 2. Alert o spadku stanu poniżej 10 (przy każdym spadku)
// =============================================================================

/**
 * @param {object} product
 * @param {number} oldStock
 * @param {number} newStock
 * @param {string|null} ogImage
 * @returns {Promise<boolean>}
 */
export async function sendLowStockDrop(product, oldStock, newStock, ogImage) {
  const diff = oldStock - newStock;

  const embed = {
    title: '📉 Stan spadł — krytycznie mało!',
    description: `**[${product.nazwa}](${product.url})**`,
    color: 0xff0000,
    fields: withOptionalSizeField(
      [
        {
          name: '📦 Poprzednia ilość',
          value: `${oldStock} egz.`,
          inline: true,
        },
        {
          name: '📦 Aktualna ilość',
          value: `**${newStock} egz.** (-${diff})`,
          inline: true,
        },
      ],
      product
    ),
    footer: { text: 'Stock Checker' },
    timestamp: new Date().toISOString(),
  };

  if (ogImage) embed.thumbnail = { url: ogImage };
  embed.author = buildAuthor(product.url);

  return sendWebhook({ embeds: [embed], components: buildButtons(product.url) });
}

// =============================================================================
// 3. Alert o wzroście stanu
// =============================================================================

/**
 * @param {object} product
 * @param {number} oldStock
 * @param {number} newStock
 * @param {string|null} ogImage
 * @returns {Promise<boolean>}
 */
export async function sendStockIncrease(product, oldStock, newStock, ogImage) {
  const diff = newStock - oldStock;

  const embed = {
    title: '📈 Stan uzupełniony!',
    description: `**[${product.nazwa}](${product.url})**`,
    color: 0x00c853,
    fields: withOptionalSizeField(
      [
        {
          name: '📦 Poprzednia ilość',
          value: `${oldStock} egz.`,
          inline: true,
        },
        {
          name: '📦 Aktualna ilość',
          value: `**${newStock} egz.** (+${diff})`,
          inline: true,
        },
      ],
      product
    ),
    footer: { text: 'Stock Checker' },
    timestamp: new Date().toISOString(),
  };

  if (ogImage) embed.thumbnail = { url: ogImage };
  embed.author = buildAuthor(product.url);

  return sendWebhook({ embeds: [embed], components: buildButtons(product.url) });
}

// =============================================================================
// 4. Alert o błędach scrapowania
// =============================================================================

/**
 * @param {object} product
 * @param {number} errorCount
 * @param {string} errorMessage
 * @returns {Promise<boolean>}
 */
export async function sendErrorAlert(product, errorCount, errorMessage) {
  const embed = {
    title: '⚠️ Powtarzający się błąd scrapowania',
    description: `**[${product.nazwa}](${product.url})**`,
    color: 0xff9800,
    fields: withOptionalSizeField(
      [
        {
          name: 'Błędów z rzędu',
          value: `${errorCount}`,
          inline: true,
        },
        {
          name: 'Ostatni błąd',
          value: (errorMessage || 'Nieznany błąd').substring(0, 200),
          inline: false,
        },
      ],
      product
    ),
    footer: { text: 'Stock Checker' },
    timestamp: new Date().toISOString(),
  };

  embed.author = buildAuthor(product.url);

  return sendWebhook({ embeds: [embed], components: buildButtons(product.url) });
}

// =============================================================================
// 5. Podsumowanie (tylko gdy były alerty)
// =============================================================================

/**
 * @param {{ total: number, checked: number, alerts: number, blocked: number, errors: number }} stats
 * @returns {Promise<boolean>}
 */
export async function sendSummary(stats) {
  if (stats.alerts === 0) return false;

  const embed = {
    title: '📊 Podsumowanie sprawdzenia stanów magazynowych',
    color: 0x2196f3,
    fields: [
      { name: 'Sprawdzono', value: `${stats.checked}/${stats.total}`, inline: true },
      { name: 'Alerty', value: `${stats.alerts}`, inline: true },
      ...(stats.blocked > 0 ? [{ name: 'Zablokowane', value: `${stats.blocked}`, inline: true }] : []),
      ...(stats.errors > 0 ? [{ name: 'Błędy', value: `${stats.errors}`, inline: true }] : []),
    ],
    footer: { text: 'Stock Checker' },
    timestamp: new Date().toISOString(),
  };

  const payload = { embeds: [embed] };

  if (process.env.SPREADSHEET_ID) {
    payload.components = [
      {
        type: 1,
        components: [
          {
            type: 2,
            style: 5,
            label: '📊 Otwórz Arkusz',
            url: `https://docs.google.com/spreadsheets/d/${process.env.SPREADSHEET_ID}`,
          },
        ],
      },
    ];
  }

  return sendWebhook(payload);
}