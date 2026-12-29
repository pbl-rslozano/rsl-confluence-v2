/**
 * providers.ts — v2.8 Step 2 (plan WP26): the data providers named in About → "Data sources & thanks".
 *
 * Names in text only (no logos). `uses` is an i18n key saying what the app reads from the provider; `apiDocs` and
 * `terms` are plain links opened in the browser, never fetched (no network host). `credit` is a required attribution
 * that must appear verbatim. Terms links marked "[terms URL not verified]" point at the provider's main terms or
 * legal page and want an owner click-check.
 */
export interface Provider {
  id: string;
  name: string;
  /** i18n key: what this app uses the provider for. */
  uses: string;
  apiDocs: string;
  terms: string;
  credit?: string;
}

export const PROVIDERS: readonly Provider[] = [
  { id: "binance", name: "Binance", uses: "about.uses.exchange",
    apiDocs: "https://developers.binance.com/docs/binance-spot-api-docs",
    terms: "https://www.binance.com/en/terms" /* [terms URL not verified] */ },
  { id: "bybit", name: "Bybit", uses: "about.uses.exchange",
    apiDocs: "https://bybit-exchange.github.io/docs/v5/intro",
    terms: "https://www.bybit.com/en/help-center/article/Terms-of-Service" /* [terms URL not verified] */ },
  { id: "bitget", name: "Bitget", uses: "about.uses.exchange",
    apiDocs: "https://www.bitget.com/api-doc/common/intro",
    terms: "https://www.bitget.com/terms-of-service" /* [terms URL not verified] */ },
  { id: "coinsph", name: "Coins.ph", uses: "about.uses.exchange",
    apiDocs: "https://coins-docs.github.io/rest-api/",
    terms: "https://coins.ph/terms-of-use" /* [terms URL not verified] */ },
  { id: "okx", name: "OKX", uses: "about.uses.exchange",
    apiDocs: "https://www.okx.com/docs-v5/en/",
    terms: "https://www.okx.com/help/okx-api-agreement" /* OKX API Agreement (last updated 28 Jul 2026), read 18 Nov 2026 — ADR-0018 §5 */ },
  { id: "coinbase", name: "Coinbase", uses: "about.uses.exchange",
    apiDocs: "https://docs.cdp.coinbase.com/exchange/introduction/welcome",
    terms: "https://www.coinbase.com/legal" /* [terms URL not verified] */ },
  { id: "upbit", name: "Upbit", uses: "about.uses.exchange",
    apiDocs: "https://global-docs.upbit.com/",
    terms: "https://upbit.com/open_api_agreement" /* Upbit Open API terms (revision effective 11 Oct 2023), read 18 Nov 2026 via docs.upbit.com — ADR-0018 §5 */ },
  // Exchange-scan audit (28 Nov 2026): Gate.io spot source.
  { id: "gate", name: "Gate.io", uses: "about.uses.exchange",
    apiDocs: "https://www.gate.com/docs/developers/apiv4/",
    terms: "https://www.gate.com/legal/user-agreement" /* [terms URL not verified] */ },
  // v2.8 Step 4a (WP25): market radar. All three are public, key-free, read-only data.
  { id: "binance-futures", name: "Binance USDⓈ-M Futures", uses: "about.uses.futures",
    apiDocs: "https://developers.binance.com/docs/derivatives/usds-margined-futures/general-info",
    terms: "https://www.binance.com/en/terms" /* [terms URL not verified] */ },
  { id: "cftc", name: "CFTC Commitments of Traders", uses: "about.uses.cot",
    apiDocs: "https://publicreportinghub.cftc.gov/",
    terms: "https://www.cftc.gov/PolicyReports/DisseminationofInformation/index.htm" /* [terms URL not verified] */ },
  { id: "defillama", name: "DefiLlama", uses: "about.uses.stablecoins",
    apiDocs: "https://defillama.com/docs/api",
    terms: "https://defillama.com/terms" /* [terms URL not verified] */ },
  { id: "binance-vision", name: "Binance Vision (archive)", uses: "about.uses.archive",
    apiDocs: "https://data.binance.vision",
    terms: "https://data.binance.vision" /* Terms of Use v1.0, CC BY-NC-SA 4.0 — see docs/measurement.md */ },
  // v2.8 WP29: Crypto Fear & Greed Index (optional widget). Terms: the source must be named right next to the data.
  { id: "alternative-me", name: "Alternative.me", uses: "about.uses.fng",
    apiDocs: "https://alternative.me/crypto/fear-and-greed-index/",
    terms: "https://alternative.me/crypto/fear-and-greed-index/" },
  // v2.11 (WP49): keyless public API; API Terms §4.3 ask for "Powered by CoinGecko" next to the data (the card shows it).
  { id: "coingecko", name: "CoinGecko", uses: "about.uses.dominance",
    apiDocs: "https://docs.coingecko.com/docs/keyless-public-api",
    terms: "https://www.coingecko.com/en/api_terms" },
  { id: "frankfurter", name: "Frankfurter", uses: "about.uses.rates",
    apiDocs: "https://frankfurter.dev",
    terms: "https://frankfurter.dev" /* [terms URL not verified] */ },
  { id: "ecb", name: "European Central Bank", uses: "about.uses.rates",
    apiDocs: "https://data.ecb.europa.eu/main-figures/ecb-reference-rates",
    terms: "https://www.ecb.europa.eu/services/disclaimer/html/index.en.html" /* [terms URL not verified] */ },
  { id: "erapi", name: "ExchangeRate-API", uses: "about.uses.rates",
    apiDocs: "https://www.exchangerate-api.com",
    terms: "https://www.exchangerate-api.com/terms" /* [terms URL not verified] */,
    credit: "Rates By Exchange Rate API" },
  { id: "fawazahmed0", name: "fawazahmed0 currency-api", uses: "about.uses.rates",
    apiDocs: "https://github.com/fawazahmed0/exchange-api",
    terms: "https://github.com/fawazahmed0/exchange-api" /* licence: see the repository [terms URL not verified] */ },
  { id: "floatrates", name: "FloatRates", uses: "about.uses.rates",
    apiDocs: "https://www.floatrates.com",
    terms: "https://www.floatrates.com" /* [terms URL not verified] */ },
  // K-Dense v2 (18 Nov 2026) B-L1: the two optional paid providers of the market radar. Only with the user's own key, held
  // in the desktop gateway, which alone contacts them (ADR-0003, WP25 data-provider keys).
  { id: "coinglass", name: "CoinGlass (paid key, desktop gateway)", uses: "about.uses.etf",
    apiDocs: "https://docs.coinglass.com/",
    terms: "https://www.coinglass.com/terms" },
  { id: "whale-alert", name: "Whale Alert (paid key, desktop gateway)", uses: "about.uses.whale",
    apiDocs: "https://developer.whale-alert.io/",
    terms: "https://developer.whale-alert.io/terms-and-conditions.html" },
];
