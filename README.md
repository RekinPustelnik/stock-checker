# 📦 Stock Checker

[![Node.js](https://img.shields.io/badge/Node.js-v20%2B-green.svg)](https://nodejs.org/)
[![Google Sheets API](https://img.shields.io/badge/Google%20Sheets-API%20v4-blue.svg)](https://developers.google.com/sheets/api)
[![Discord Webhook](https://img.shields.io/badge/Discord-Webhook%20Alerts-5865F2.svg)](https://discord.com)
[![GitHub Actions](https://img.shields.io/badge/Automated-GitHub%20Actions-2088FF.svg)](https://github.com/features/actions)

Automatyczny monitor stanów magazynowych (liczby dostępnych egzemplarzy) produktów ze sklepów internetowych. Pobiera listę z **Google Sheets**, zapisuje aktualną ilość sztuk z powrotem do arkusza i wysyła powiadomienia na **Discorda** za pomocą webhooka. Uruchamia się cyklicznie co godzinę w **GitHub Actions**.

---

## 🏬 Obsługiwane domeny

Parsery ilości są przypisane per domena w [src/scraper.js](src/scraper.js):

- **`sklep-dango.pl`** — odczyt dokładnej liczby sztuk z elementu `p#StanMagazynowy strong[itemprop="value"]`.
- **`mangastore.pl`** — odczyt dokładnego limitu magazynowego przez bezpieczne zapytanie pre-flight koszyka (`/javascript/skrypty.php` → `POST /inne/do_koszyka_ilosc.php` z dużą ilością, bez dodawania produktu do koszyka; dla `out of stock` zwraca `0`).
- **`esotiq.com`** — odczyt dokładnej liczby sztuk z pola `availability` w `#__NEXT_DATA__` (`props.pageProps.contentData.modelColor.products`).
  - Jeśli kolumna **C (`Rozmiar`)** pozostanie **pusta** — bot śledzi i wypisuje **wszystkie** rozmiary produktu ze strony.
  - Jeśli w kolumnie **C (`Rozmiar`)** wpiszesz **jeden** rozmiar (np. `S/M`) — w arkuszu zapisywana jest sama liczba bez nazwy rozmiaru.
  - Jeśli wpiszesz **kilka** rozmiarów po przecinku (np. `L, XL` albo `S/M, L/XL`) lub produkt przy pustym **C** ma kilka rozmiarów — bot zapisuje w kolumnach **D**, **E** i **F** wyłącznie wybrane (lub wszystkie przy pustym C) rozmiary w formacie `L - 5; XL - 3` i śledzi progi/alerty osobno dla każdego rozmiaru (z osobnym alertem Discord per rozmiar). Brak któregokolwiek ze wskazanych rozmiarów na stronie traktowany jest jako błąd w kolumnie **H**.

---

## 🔔 Reguły powiadomień

1. **Pierwsze sprawdzenie (baseline):** Gdy kolumna **D (`Ile pozostało`)** jest pusta, bot zapisuje stan początkowy bez wysyłania alertu.
2. **Spadek poniżej progów (`100`, `50`, `10`, `1`):** Jednorazowy alert przy pierwszym przekroczeniu progu w dół (spadek do `0` wysyła alert `Wyprzedane!`; przy większym przeskoku — np. ze `120` na `40` — wybierany jest najniższy nowo przekroczony próg, czyli `< 50`).
3. **Każdy spadek poniżej `10` (`0 < ilość < 10`):** Gdy ilość jest w zakresie `1–9` i jest niższa niż przy poprzednim sprawdzeniu (np. `8 → 7`), bot wysyła alert `Stan spadł!` przy **każdym** takim spadku. Gdy ilość się nie zmienia, alertu nie ma (nie ma już codziennego przypomnienia). Przekroczenie progu `10` (np. `12 → 8`) i wyprzedanie (`→ 0`) mają własne alerty z reguły 2 i nie dublują się z tym.
4. **Wzrost ilości:** Alert wysyłany przy wzroście względem poprzedniego sprawdzenia **wyłącznie wtedy, gdy poprzednia ilość była poniżej `10`**.
5. **Błędy i blokady antybotowe:**
   - Scraper używa `impit` (emulacja TLS/HTTP2 Chrome/Firefox + izolowany cookie jar + warmup strony głównej) oraz wykrywa blokady antybotowe (HTTP `401/403/406/429/503` lub strony challenge — nie nabijają licznika błędów).
   - Prawdziwe błędy (np. 404, nieznany rozmiar, brak selektora) zwiększają licznik w kolumnie **H (`Błędy z rzędu`)**; co **5** kolejnych błędów (`5, 10, 15...`) wysyłany jest alert na Discorda. Udane sprawdzenie zeruje licznik.

---

## 📊 Przygotowanie arkusza Google Sheets

Utwórz arkusz Google Sheets i nazwij zakładkę **`Produkty`**. W 1. wierszu ustaw nagłówki od **A** do **H** (dane produktów wpisujesz od 2. wiersza):

| Kolumna | Nagłówek | Kto uzupełnia | Opis |
|---|---|---|---|
| **A** | `Nazwa` | Ty | Dowolna nazwa produktu (wymagana) |
| **B** | `Link` | Ty | Pełny URL strony produktu (wymagany) |
| **C** | `Rozmiar` | Ty *(opcjonalnie)* | Np. `S/M` albo `S/M, L/XL` (dla sklepów z rozmiarami, np. `esotiq.com`; zostaw puste dla `sklep-dango.pl` i `mangastore.pl` lub aby śledzić wszystkie rozmiary osobno) |
| **D** | `Ile pozostało` | Bot | Aktualnie odczytana liczba sztuk (np. `50`, a przy wielu rozmiarach: `S/M - 39; L/XL - 34`) |
| **E** | `Ostatnio powiadomiono przy ilości` | Bot | Ilość sztuk przy ostatnim wysłanym alercie (pilnuje progów `100 / 50 / 10 / 1`; przy wielu rozmiarach format `S/M - 39; L/XL - 34`) |
| **F** | `Data ostatniego powiadomienia` | Bot | Data i godzina ostatniego alertu (`DD.MM.YYYY, HH:MM`, `Europe/Warsaw`; przy wielu rozmiarach format `S/M - 01.12.2026, 10:30; L/XL - ...`) |
| **G** | `Data ostatniego sprawdzenia` | Bot | Data i godzina ostatniego sprawdzenia (`DD.MM.YYYY, HH:MM`, `Europe/Warsaw`) |
| **H** | `Błędy z rzędu` | Bot | Licznik kolejnych błędów scrapowania (resetowany do `0` po sukcesie) |

---

## 🚀 Konfiguracja API i GitHub Actions

1. **Google Sheets API:**
   - W Google Cloud Console włącz **Google Sheets API**, utwórz Service Account i wygeneruj klucz JSON.
   - Udostępnij swój arkusz adresowi e-mail konta usługi (`client_email`) z rolą **Edytor**.
2. **Discord Webhook:**
   - W ustawieniach wybranego kanału Discord (*Integracje → Webhooki*) utwórz webhook i skopiuj URL.
3. **Sekrety w GitHubie (`Settings → Secrets and variables → Actions`):**
   - `GOOGLE_SERVICE_ACCOUNT_EMAIL`
   - `GOOGLE_PRIVATE_KEY`
   - `SPREADSHEET_ID`
   - `DISCORD_WEBHOOK_URL`
4. Workflow [.github/workflows/check-stock.yml](.github/workflows/check-stock.yml) uruchamia się automatycznie co godzinę (`0 * * * *`) oraz ręcznie przez *Run workflow* (`workflow_dispatch`).

---

## 🛠️ Uruchomienie lokalne i narzędzia

```bash
# 1. Klonowanie i instalacja zależności
git clone https://github.com/RekinPustelnik/stock-checker.git
cd stock-checker
npm install

# 2. Konfiguracja zmiennych środowiskowych
cp .env.example .env
# Uzupełnij .env własnymi kluczami

# 3. Pełne uruchomienie (odczyt i zapis do Google Sheets + alerty Discord)
npm run check

# 4. Tryb symulacji (bez zapisu do arkusza i bez wysyłki na Discorda)
npm run check:dry

# 5. Testy jednostkowe
npm test

# 6. Szybki test pojedynczej strony na żywo
npm run test-dango
npm run test-esotiq
npm run test-mangastore
node scripts/test-esotiq.js "https://esotiq.com/pl/pl/legginsy-wet-czarny-44131-99X" "S/M"
```

---

## 🌐 Tryby pobierania: `local` i `cloud`

Z domowego IP część sklepów przepuszcza Impit albo prawdziwą przeglądarkę, a z chmury (GitHub Actions) blokuje wszystko. Dlatego:

- **`local`** (domyślnie poza CI: twój komputer, Harmonogram zadań): jeśli Impit jest zablokowany, bot próbuje jeszcze **przeglądarki bez okna** (zainstalowany Chrome, a gdy go nie ma, Edge, przez `playwright-core`, z rozgrzewką sesji i udawaną aktywnością). Domena, na której przeglądarka zawiodła, jest pomijana do końca przebiegu.
- **`cloud`** (domyślnie w GitHub Actions, gdzie jest ustawione `CI`): bez przeglądarki, tylko Impit. Zablokowane strony są pomijane bez nabijania błędów.

Tryb wymusisz zmienną `SCRAPE_MODE=local|cloud` albo flagą `--local` / `--cloud`. `BROWSER_FALLBACK=0` wyłącza przeglądarkę nawet lokalnie, a `BROWSER_CHANNEL=chrome|msedge` wskazuje, której użyć.

Kod sam nie czyta `.env`, więc lokalnie uruchamiaj tak (Node 20.6+): `node --env-file=.env src/index.js` (z `--dry-run` do próby bez zapisu i powiadomień).

## 📁 Struktura projektu

```text
stock-checker/
├── .github/
│   └── workflows/
│       └── check-stock.yml     # Harmonogram GitHub Actions (co godzinę)
├── scripts/
│   ├── test-dango.js           # Ręczny test scrapera dla sklep-dango.pl
│   ├── test-esotiq.js          # Ręczny test scrapera dla esotiq.com
│   └── test-mangastore.js      # Ręczny test scrapera dla mangastore.pl
├── src/
│   ├── discord.js              # Alerty Discord (progi, spadki <10, wzrost, błędy)
│   ├── index.js                # Główna logika sprawdzania i reguł powiadomień
│   ├── matcher.js              # Dopasowywanie rozmiarów (dokładne i listy po przecinku)
│   ├── scraper.js              # Pobieranie HTML (impit + detekcja blokad) i parsery per domena
│   └── sheets.js               # Odczyt i zapis Google Sheets API v4
├── tests/
│   ├── notification.test.js    # Testy progów 100/50/10/1, spadków poniżej 10, wzrostu i kolumn
│   └── scraper.test.js         # Testy detekcji blokad, parserów (dango, esotiq, mangastore) i retry
├── .env.example                # Szablon zmiennych środowiskowych
├── .gitignore
├── package.json
└── README.md
```

---

## ➕ Jak dodać kolejną domenę

1. Napisz parser `parseNowySklep(html, size)` w [src/scraper.js](src/scraper.js) zwracający `{ stock, items, ogImage }` (gdzie `items` to lista `{ size, stock }`).
2. Zarejestruj domenę w mapie `DOMAIN_PARSERS` w [src/scraper.js](src/scraper.js) (lub dodaj obsługę asynchroniczną w `scrapeStock`, jeśli sklep wymaga dodatkowych zapytań jak `mangastore.pl`).
3. Dodaj przypadki testowe w [tests/scraper.test.js](tests/scraper.test.js) i opcjonalnie skrypt testowy w `scripts/`.
