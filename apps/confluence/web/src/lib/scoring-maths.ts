/**
 * scoring-maths.ts — v2.10 (WP38 step 1, "Open the scoring maths").
 * ----------------------------------------------------------------------------
 * A readable description of the Classic engine (ENGINE_VERSION 2.4.0, config id 5c30b5c39f5ba3f2): for each of
 * the 21 calculators in INDICATORS (18 voting, 3 informational) its parameters, formula, validity rule and
 * vote rule. The in-app "Scoring maths" page renders this table, and docs/scoring-maths.md carries the same
 * table as a machine-readable block.
 *
 * The engine keeps its per-indicator thresholds as literals inside each function, so this table QUOTES them:
 * every `code` fragment below must occur verbatim in that function's source, and every number in a rule's
 * text must occur in its fragment (scoring-maths.test.mjs). Order, ids, names, blocs and categories are
 * checked against INDICATORS, VOTING_SLOT_IDS, VOTING_INDICATORS and a live runConfluence call. The
 * aggregation constants are read from the engine exports, never copied.
 *
 * Description only: nothing here is imported by the engine, so the engine and its config id are unchanged.
 * ----------------------------------------------------------------------------
 */
import {
  VOTING_BLOCS, NEUTRAL_BAND, STRONG_BAND, MIN_VALID_VOTING_SHARE, LOW_VOLATILITY_PERCENTILE,
  ER_PERIOD, ER_GATE_LOW, ER_GATE_HIGH, type BlocName,
} from "./indicators";
import { ENGINE_VERSION, ENGINE_BARS, MIN_ENGINE_BARS, engineConfigId } from "./engine-config";
import { V2_ENGINE_VERSION, v2ConfigId } from "./confluence-v2";

/** Repository path of the formulas document, and where it can be read. */
export const SCORING_MATHS_DOC_PATH = "docs/scoring-maths.md";
export const SCORING_MATHS_DOC_URL = "https://github.com/pbl-rslozano/rsl-confluence-v2/blob/main/docs/scoring-maths.md";

export interface MathsRule {
  /** The rule as shown (math notation, English). */
  text: string;
  /** Fragment(s) quoted verbatim from the indicator's function. */
  code: string | string[];
}

export interface MathsParam {
  name: string;
  value: number;
  /** Fragment quoted verbatim; `src` names another engine file when the default lives there. */
  code: string;
  src?: "fvg.ts";
}

export interface IndicatorMaths {
  /** Voting id (scoring-profile.ts), or atr / stddev / fvg for the informational calculators. */
  id: string;
  /** Function in indicators.ts. */
  fn: string;
  /** Display name (VOTING_INDICATORS for voters). */
  name: string;
  /** Name(s) the engine puts on its result. */
  resultNames: string[];
  bloc: BlocName;
  category: string;
  voting: boolean;
  params: MathsParam[];
  formula: string;
  /** Vote +1 (BULLISH) when … ; null for informational rows. Otherwise the vote is 0 (NEUTRAL). */
  bull: MathsRule | null;
  /** Vote −1 (BEARISH) when … */
  bear: MathsRule | null;
  /** When the result is valid (a valid result votes; an invalid one is excluded from the count). */
  valid: MathsRule;
  /** Fewest bars with which the calculator returns a valid result (checked on the engine's fingerprint series). */
  minBars: number;
}

export const SCORING_MATHS: readonly IndicatorMaths[] = [
  {
    id: "sma", fn: "indSMA", name: "SMA 20/50", resultNames: ["SMA 20/50"], bloc: "trend", category: "Trend", voting: true,
    params: [{ name: "fast", value: 20, code: "sma(closes, 20)" }, { name: "slow", value: 50, code: "sma(closes, 50)" }],
    formula: "a = SMA(close, 20), b = SMA(close, 50) on the last bar; SMA(x, n) = (x_t + … + x_{t−n+1}) / n; value = a − b",
    bull: { text: "a > b", code: 'a > b ? "BULLISH"' },
    bear: { text: "a < b", code: 'a < b ? "BEARISH"' },
    minBars: 50,
    valid: { text: "a and b finite", code: ["sma(closes, 50)", "if (!fin(a) || !fin(b))"] },
  },
  {
    id: "ema", fn: "indEMA", name: "EMA 9/21", resultNames: ["EMA 9/21"], bloc: "trend", category: "Trend", voting: true,
    params: [{ name: "fast", value: 9, code: "ema(closes, 9)" }, { name: "slow", value: 21, code: "ema(closes, 21)" }],
    formula: "a = EMA(close, 9), b = EMA(close, 21); EMA(x, n): seed = mean of the first n values, then EMA_t = x_t·k + EMA_{t−1}·(1 − k), k = 2 / (n + 1); value = a − b",
    bull: { text: "a > b", code: 'a > b ? "BULLISH"' },
    bear: { text: "a < b", code: 'a < b ? "BEARISH"' },
    minBars: 21,
    valid: { text: "a and b finite", code: ["ema(closes, 21)", "if (!fin(a) || !fin(b))"] },
  },
  {
    id: "macd", fn: "indMACD", name: "MACD 12/26/9", resultNames: ["MACD 12/26/9"], bloc: "trend", category: "Trend", voting: true,
    params: [
      { name: "fast", value: 12, code: "ema(closes, 12)" }, { name: "slow", value: 26, code: "ema(closes, 26)" },
      { name: "signal", value: 9, code: "ema(macdLine.slice(validStart), 9)" }, { name: "signalStart", value: 25, code: "const validStart = 25;" },
    ],
    formula: "M = EMA(close, 12) − EMA(close, 26); S = EMA(M, 9) computed on M from bar index 25 on; H = M − S (value); H′ = M′ − S′ on the bar before",
    bull: { text: "M > S and H > H′", code: 'if (m > s && hist > histPrev) state = "BULLISH"' },
    bear: { text: "M < S and H < H′", code: 'else if (m < s && hist < histPrev) state = "BEARISH"' },
    minBars: 35,
    valid: { text: "M, S, M′, S′ finite", code: "if (!fin(m) || !fin(s) || !fin(mPrev) || !fin(sPrev))" },
  },
  {
    id: "adx", fn: "indADX", name: "ADX 14", resultNames: ["ADX 14"], bloc: "trend", category: "Trend", voting: true,
    params: [{ name: "period", value: 14, code: "const period = 14;" }, { name: "trendLevel", value: 25, code: "if (a > 25) {" }],
    formula: "up = H_t − H_{t−1}, down = L_{t−1} − L_t; +DM = up if up > down and up > 0, else 0; −DM = down if down > up and down > 0, else 0; "
      + "S± = sum of the first 14 DM, then S± ← S± − S±/14 + DM; ATR = Wilder ATR(14); +DI = 100·(S+/14)/ATR, −DI = 100·(S−/14)/ATR; "
      + "DX = 100·|+DI − −DI| / (+DI + −DI) (0 when the sum is 0); ADX = mean of the first 14 DX, then ADX_t = (ADX_{t−1}·13 + DX_t)/14 (value)",
    bull: { text: "ADX > 25 and +DI > −DI", code: ["if (a > 25) {", 'if (pdi > mdi) state = "BULLISH"'] },
    bear: { text: "ADX > 25 and −DI > +DI", code: ["if (a > 25) {", 'else if (mdi > pdi) state = "BEARISH"'] },
    minBars: 29,
    valid: { text: "ADX, +DI, −DI finite", code: "if (!fin(a) || !fin(pdi) || !fin(mdi))" },
  },
  {
    id: "psar", fn: "indPSAR", name: "Parabolic SAR", resultNames: ["Parabolic SAR"], bloc: "trend", category: "Trend", voting: true,
    params: [
      { name: "afStart", value: 0.02, code: "let af = 0.02;" }, { name: "afStep", value: 0.02, code: "af = Math.min(af + 0.02, 0.2);" },
      { name: "afMax", value: 0.2, code: "af = Math.min(af + 0.02, 0.2);" },
    ],
    formula: "Start rising with EP = H_0, SAR = L_0, AF = 0.02. Each bar: SAR ← SAR + AF·(EP − SAR). Rising: if L_t < SAR, turn falling with SAR = EP, EP = L_t, AF = 0.02; "
      + "else if H_t > EP, EP = H_t and AF = min(AF + 0.02, 0.2). Falling: mirror image (H_t > SAR turns rising). SAR is not clamped to the previous bars' range. value = close − SAR",
    bull: { text: "close > SAR", code: 'cur > s ? "BULLISH"' },
    bear: { text: "close < SAR", code: 'cur < s ? "BEARISH"' },
    minBars: 5,
    valid: { text: "enough bars and SAR finite", code: ["if (n < 5)", "if (!fin(s))"] },
  },
  {
    id: "ichimoku", fn: "indIchimoku", name: "Ichimoku Cloud", resultNames: ["Ichimoku Cloud"], bloc: "trend", category: "Trend", voting: true,
    params: [
      { name: "tenkan", value: 9, code: "periodHigh(9, srcIndex)" }, { name: "kijun", value: 26, code: "periodHigh(26, srcIndex)" },
      { name: "spanB", value: 52, code: "periodHigh(52, srcIndex)" }, { name: "displacement", value: 26, code: "const displacement = 26;" },
    ],
    formula: "j = n − 1 − 26 (the bar whose cloud is drawn under the last bar); Tenkan = (HH_9 + LL_9)/2, Kijun = (HH_26 + LL_26)/2, SpanA = (Tenkan + Kijun)/2, "
      + "SpanB = (HH_52 + LL_52)/2, all at bar j (HH_p / LL_p = highest high / lowest low of the p bars ending at j); top = max(SpanA, SpanB), bottom = min; value = close − (top + bottom)/2",
    bull: { text: "close > top", code: 'cur > top ? "BULLISH"' },
    bear: { text: "close < bottom", code: 'cur < bot ? "BEARISH"' },
    minBars: 78,
    valid: { text: "j inside the series with a full SpanB window", code: "if (srcIndex < 51)" },
  },
  {
    id: "supertrend", fn: "indSupertrend", name: "Supertrend 10/3", resultNames: ["Supertrend 10/3"], bloc: "trend", category: "Trend", voting: true,
    params: [{ name: "atrPeriod", value: 10, code: "const period = 10;" }, { name: "multiplier", value: 3, code: "const mult = 3;" }],
    formula: "basis = (H + L)/2; UB = basis + 3·ATR(10), LB = basis − 3·ATR(10) (Wilder ATR); final upper FU_t = UB if UB < FU_{t−1} or close_{t−1} > FU_{t−1}, else FU_{t−1}; "
      + "final lower FL_t = LB if LB > FL_{t−1} or close_{t−1} < FL_{t−1}, else FL_{t−1}; direction seeded on the first bar with an ATR (up if close ≥ basis), "
      + "then up → down when close < FL_t, down → up when close > FU_t; ST = FL_t when up, FU_t when down; value = close − ST",
    bull: { text: "close > ST", code: 'state: cur > val ? "BULLISH" : "BEARISH"' },
    bear: { text: "close ≤ ST (never neutral when valid)", code: 'state: cur > val ? "BULLISH" : "BEARISH"' },
    minBars: 11,
    valid: { text: "ST finite and direction seeded", code: "if (!fin(val) || dir === 0)" },
  },
  {
    id: "rsi", fn: "indRSI", name: "RSI 14", resultNames: ["RSI 14"], bloc: "meanReversion", category: "Momentum", voting: true,
    params: [{ name: "period", value: 14, code: "const period = 14;" }],
    formula: "change c_i = close_i − close_{i−1} (c ≥ 0 counts as gain); G, L = mean gain and loss of the first 14 changes, then G ← (G·13 + gain)/14, L ← (L·13 + loss)/14; "
      + "RSI = 50 when G = L = 0, 100 when L = 0, else 100 − 100/(1 + G/L) (value)",
    bull: { text: "RSI ≤ 30", code: 'r <= 30 ? "BULLISH"' },
    bear: { text: "RSI ≥ 70", code: 'r >= 70 ? "BEARISH"' },
    minBars: 15,
    valid: { text: "enough bars and RSI finite", code: ["if (closes.length < period + 1)", "if (!fin(r))"] },
  },
  {
    id: "stochastic", fn: "indStoch", name: "Stochastic 14/3", resultNames: ["Stochastic 14/3"], bloc: "meanReversion", category: "Momentum", voting: true,
    params: [{ name: "period", value: 14, code: "const period = 14;" }, { name: "smoothD", value: 3, code: "sma(pk, 3)" }],
    formula: "%K = 100·(close − LL_14)/(HH_14 − LL_14), 50 when HH_14 = LL_14 (value); %D = SMA(%K, 3) (must exist, does not vote)",
    bull: { text: "%K < 20", code: 'kv < 20 ? "BULLISH"' },
    bear: { text: "%K > 80", code: 'kv > 80 ? "BEARISH"' },
    minBars: 17,
    valid: { text: "enough bars; %K and %D finite on the last two bars", code: ["if (n < period + 3)", "if (!fin(kv) || !fin(dv) || !fin(kvPrev) || !fin(dvPrev))"] },
  },
  {
    id: "cci", fn: "indCCI", name: "CCI 20", resultNames: ["CCI 20"], bloc: "trend", category: "Momentum", voting: true,
    params: [{ name: "period", value: 20, code: "const period = 20;" }, { name: "constant", value: 0.015, code: "(0.015 * meanDev)" }],
    formula: "TP = (H + L + C)/3; m = SMA(TP, 20); MD = mean of |TP_j − m| over the last 20 bars; CCI = (TP − m)/(0.015·MD), 0 when MD = 0 (value)",
    bull: { text: "CCI > 100", code: 'c > 100 ? "BULLISH"' },
    bear: { text: "CCI < −100", code: 'c < -100 ? "BEARISH"' },
    minBars: 20,
    valid: { text: "enough bars and CCI finite", code: ["if (tp.length < period)", "if (!fin(c))"] },
  },
  {
    id: "williams", fn: "indWilliamsR", name: "Williams %R 14", resultNames: ["Williams %R 14"], bloc: "meanReversion", category: "Momentum", voting: true,
    params: [{ name: "period", value: 14, code: "const period = 14;" }],
    formula: "%R = −100·(HH_14 − close)/(HH_14 − LL_14), −50 when HH_14 = LL_14 (value)",
    bull: { text: "%R ≤ −80", code: 'w <= -80 ? "BULLISH"' },
    bear: { text: "%R ≥ −20", code: 'w >= -20 ? "BEARISH"' },
    minBars: 14,
    valid: { text: "enough bars and %R finite", code: ["if (n < period)", "if (!fin(w))"] },
  },
  {
    id: "ao", fn: "indAO", name: "Awesome Osc.", resultNames: ["Awesome Osc."], bloc: "trend", category: "Momentum", voting: true,
    params: [{ name: "fast", value: 5, code: "sma(med, 5)" }, { name: "slow", value: 34, code: "sma(med, 34)" }],
    formula: "median = (H + L)/2; AO = SMA(median, 5) − SMA(median, 34) (value); AO′ = AO on the bar before",
    bull: { text: "AO > 0 and AO > AO′", code: 'if (a > 0 && a > aPrev) state = "BULLISH"' },
    bear: { text: "AO < 0 and AO < AO′", code: 'else if (a < 0 && a < aPrev) state = "BEARISH"' },
    minBars: 35,
    valid: { text: "AO and AO′ finite", code: "if (!fin(a) || !fin(aPrev))" },
  },
  {
    id: "mfi", fn: "indMFI", name: "MFI 14", resultNames: ["MFI 14"], bloc: "meanReversion", category: "Momentum", voting: true,
    params: [{ name: "period", value: 14, code: "const period = 14;" }],
    formula: "TP = (H + L + C)/3, MF = TP·volume; P = sum of MF over the last 14 bars with TP_i > TP_{i−1}, N = sum where TP_i < TP_{i−1} (running sums); "
      + "MFI = 50 when P = N = 0, 100 when N = 0, else 100 − 100/(1 + P/N) (value)",
    bull: { text: "MFI ≤ 20", code: 'mfi <= 20 ? "BULLISH"' },
    bear: { text: "MFI ≥ 80", code: 'mfi >= 80 ? "BEARISH"' },
    minBars: 15,
    valid: { text: "enough bars, MFI finite, and the series has usable volume", code: ["if (n < period + 1)", "if (!fin(mfi))"] },
  },
  {
    id: "bollinger", fn: "indBollinger", name: "Bollinger 20/2", resultNames: ["Bollinger 20/2"], bloc: "breakout", category: "Volatility", voting: true,
    params: [{ name: "period", value: 20, code: "sma(closes, 20)" }, { name: "width", value: 2, code: "const upper = m + 2 * s;" }],
    formula: "m = SMA(close, 20), s = population standard deviation of the last 20 closes; upper = m + 2s, lower = m − 2s; value = (close − m)/s (0 when s = 0)",
    bull: { text: "close > upper", code: 'cur > upper ? "BULLISH"' },
    bear: { text: "close < lower", code: 'cur < lower ? "BEARISH"' },
    minBars: 20,
    valid: { text: "m and s finite", code: "if (!fin(m) || !fin(s))" },
  },
  {
    id: "atr", fn: "indATR", name: "ATR 14", resultNames: ["ATR 14"], bloc: "volatility", category: "Volatility", voting: false,
    params: [{ name: "period", value: 14, code: "atr(k, 14)" }, { name: "minValues", value: 20, code: "if (a.length < 20)" }],
    formula: "TR = max(H − L, |H − C_{t−1}|, |L − C_{t−1}|); ATR = Wilder ATR(14) (seed = mean of the first 14 TR, then ATR_t = (ATR_{t−1}·13 + TR_t)/14); "
      + "percentile = rank / (N − 1), rank = position of the first value ≥ the current ATR among all N finite ATR values sorted ascending (value). Does not vote: "
      + "percentile < LOW_VOLATILITY_PERCENTILE marks low volatility",
    bull: null,
    bear: null,
    minBars: 34,
    valid: { text: "enough finite ATR values", code: "if (a.length < 20)" },
  },
  {
    id: "keltner", fn: "indKeltner", name: "Keltner 20/10", resultNames: ["Keltner 20/10"], bloc: "breakout", category: "Volatility", voting: true,
    params: [{ name: "emaPeriod", value: 20, code: "ema(closes, 20)" }, { name: "atrPeriod", value: 10, code: "atr(k, 10)" }, { name: "width", value: 2, code: "const upper = m + 2 * av;" }],
    formula: "m = EMA(close, 20), a = Wilder ATR(10); upper = m + 2a, lower = m − 2a; value = (close − m)/a (0 when a = 0)",
    bull: { text: "close > upper", code: 'cur > upper ? "BULLISH"' },
    bear: { text: "close < lower", code: 'cur < lower ? "BEARISH"' },
    minBars: 20,
    valid: { text: "m and a finite", code: "if (!fin(m) || !fin(av))" },
  },
  {
    id: "stddev", fn: "indStdDev", name: "Std Dev 20", resultNames: ["Std Dev 20"], bloc: "volatility", category: "Volatility", voting: false,
    params: [{ name: "period", value: 20, code: "rollingStdDev(closes, 20)" }],
    formula: "σ = population standard deviation of the last 20 closes (value); expanding when σ_t > σ_{t−1}, else compressing. Does not vote",
    bull: null,
    bear: null,
    minBars: 21,
    valid: { text: "σ finite on the last two bars", code: "if (!fin(cur) || !fin(prevSd))" },
  },
  {
    id: "vwap", fn: "indVWAP", name: "VWAP", resultNames: ["VWAP (session)", "VWAP (20-bar)"], bloc: "flow", category: "Volume", voting: true,
    params: [{ name: "sessionMinBars", value: 3, code: "if (session.length >= 3)" }, { name: "fallbackBars", value: 20, code: "series = k.slice(-20);" }],
    formula: "Bars: below a 1-day interval, those since 00:00 UTC of the last bar's day if there are at least 3 (\"VWAP (session)\"), else the last 20 (\"VWAP (20-bar)\"); "
      + "1-day interval and above: the last 20. VWAP = Σ TP·volume / Σ volume, TP = (H + L + C)/3; value = (close − VWAP)/VWAP",
    bull: { text: "close > VWAP", code: 'cur > vwap ? "BULLISH"' },
    bear: { text: "close < VWAP", code: 'cur < vwap ? "BEARISH"' },
    minBars: 1,
    valid: { text: "Σ volume > 0, VWAP finite, and the series has usable volume", code: ["if (cumV <= 0)", "if (!fin(vwap))"] },
  },
  {
    id: "obv", fn: "indOBV", name: "OBV", resultNames: ["OBV"], bloc: "flow", category: "Volume", voting: true,
    params: [{ name: "average", value: 20, code: "sma(obv, 20)" }, { name: "minBars", value: 21, code: "if (n < 21)" }],
    formula: "OBV_0 = 0; OBV_t = OBV_{t−1} + volume if close rises, − volume if it falls, unchanged otherwise; avg = SMA(OBV, 20); value = OBV − avg",
    bull: { text: "OBV > avg", code: 'cur > avg ? "BULLISH"' },
    bear: { text: "OBV < avg", code: 'cur < avg ? "BEARISH"' },
    minBars: 21,
    valid: { text: "enough bars, Σ volume after the first bar > 0, avg finite, and the series has usable volume", code: ["if (n < 21)", "if (totalVolume <= 0)", "if (!fin(avg))"] },
  },
  {
    id: "cmf", fn: "indCMF", name: "CMF 20", resultNames: ["CMF 20"], bloc: "flow", category: "Volume", voting: true,
    params: [{ name: "period", value: 20, code: "const period = 20;" }, { name: "threshold", value: 0.05, code: 'cmf > 0.05 ? "BULLISH"' }],
    formula: "MFV = ((C − L) − (H − C))/(H − L)·volume, 0 when H = L; CMF = Σ MFV / Σ volume over the last 20 bars (value)",
    bull: { text: "CMF > 0.05", code: 'cmf > 0.05 ? "BULLISH"' },
    bear: { text: "CMF < −0.05", code: 'cmf < -0.05 ? "BEARISH"' },
    minBars: 20,
    valid: { text: "enough bars, Σ volume > 0, CMF finite, and the series has usable volume", code: ["if (n < period)", "if (sumVol <= 0)", "if (!fin(cmf))"] },
  },
  {
    id: "fvg", fn: "indFVG", name: "FVG (imbalance)", resultNames: ["FVG (imbalance)"], bloc: "volatility", category: "Structure", voting: false,
    params: [
      { name: "minGapAtr", value: 0.5, code: "minGapAtr: 0.5,", src: "fvg.ts" },
      { name: "maxZones", value: 24, code: "maxZones: 24,", src: "fvg.ts" },
      { name: "minModifier", value: 0.85, code: "minModifier: 0.85,", src: "fvg.ts" },
      { name: "maxModifier", value: 1.15, code: "maxModifier: 1.15,", src: "fvg.ts" },
    ],
    formula: "Bullish gap at bar t when L_t > H_{t−2}, bearish when H_t < L_{t−2}, kept when its size ≥ 0.5 × ATR (mean true range of up to 14 bars ending at t−1); "
      + "value = number of gaps not yet filled (at most the 24 most recent). Does not vote: after scoring it only scales the displayed confidence by a factor in [0.85, 1.15]",
    bull: null,
    bear: null,
    minBars: 0,
    valid: { text: "always valid (context only)", code: "valid: true," },
  },
];

export interface MathsBloc {
  bloc: BlocName;
  members: IndicatorMaths[];
  /** True for the bloc weighted (1 − g) by the efficiency-ratio gate. */
  gated: boolean;
}

/** Everything the "Scoring maths" page shows, read from the engine's exports. */
export function scoringMathsModel() {
  const voting = SCORING_MATHS.filter((r) => r.voting);
  return {
    engineVersion: ENGINE_VERSION,
    configId: engineConfigId(),
    engineBars: ENGINE_BARS,
    minEngineBars: MIN_ENGINE_BARS,
    neutralBand: NEUTRAL_BAND,
    strongBand: STRONG_BAND,
    minValidShare: MIN_VALID_VOTING_SHARE,
    minValid: Math.ceil(voting.length * MIN_VALID_VOTING_SHARE),
    lowVolatilityPercentile: LOW_VOLATILITY_PERCENTILE,
    erPeriod: ER_PERIOD,
    erGateLow: ER_GATE_LOW,
    erGateHigh: ER_GATE_HIGH,
    blocs: VOTING_BLOCS.map((bloc): MathsBloc => ({ bloc, members: voting.filter((r) => r.bloc === bloc), gated: bloc === "meanReversion" })),
    indicators: SCORING_MATHS,
    v2: { version: V2_ENGINE_VERSION, configId: v2ConfigId() },
    docPath: SCORING_MATHS_DOC_PATH,
    docUrl: SCORING_MATHS_DOC_URL,
  };
}

export type ScoringMathsModel = ReturnType<typeof scoringMathsModel>;
