# Scoring maths — Classic engine 2.4.0 (`5c30b5c39f5ba3f2`)

rsL Confluence Terminal. This document states exactly how the **Classic** score of the terminal is computed: every
indicator, its parameters, its formula and its vote rule, how the votes become a score, and how the engine's identity
(config id) is derived. It describes what the **code does**, not what it should do; where a comment in the code says
something different, the difference is listed in section 10.

- Engine version (`engine-config.ts`: `export const ENGINE_VERSION = "2.4.0";`), config id `5c30b5c39f5ba3f2`
  (`engine-config.ts`: `export function engineConfigId(`).
- Code is cited by file name and a quoted piece of its code, for example
  `indicators.ts`: `export function runConfluence(`; the files are in `apps/confluence/web/src/lib/`. Search the file
  for the quoted text.
- How this document is kept true (section 9): the tables in sections 3 and 4.1 and the block in section 11 are
  generated from the indicator table in `scoring-maths.ts`, whose every parameter and threshold is quoted verbatim from
  the engine source and checked on every `pnpm test`; `scoring-maths-doc.test.mjs` fails if this file's generated parts
  differ from it, if a quoted fragment is missing from the code, or if the prose outside the quoted code states a
  different value for one of the nine named engine constants, the low-volatility threshold, the gate boundaries or
  formula, the label bands, the evidence floor or the rounding example. Other prose is reviewed by hand.
- Golden test vectors (inputs and exact outputs) are in [`docs/scoring-vectors/vectors.json`](scoring-vectors/vectors.json) (section 9).
- The app shows the same indicator list, parameters and vote rules from the engine's own constants under
  **Scoring profile → Scoring maths**.
- Paper trading only. A score describes closed candles; it is not a forecast and not financial advice.

Notation: O, H, L, C = open, high, low, close of a bar; t = the last bar; x_{t−1} = the bar before; "finite" = a
real number (not NaN or ±∞). Formulas use + − × ÷, √, |x|, max, min, clamp(x, lo, hi) = min(max(x, lo), hi) and
rounding.

## 1. Input: closed candles, a fixed window, warm-up

**Closed candles only.** The data layer removes every bar whose close time is still in the future before the engine
sees the series: `dropUnclosed` sorts by open time and pops bars while the close time is after now
(`market-client.ts`: `while (out.length && barCloseTime(out[out.length - 1].time, intervalMs) > now) out.pop();`).
A monthly bar closes at the start of the next UTC month, any other bar at open + interval
(`market-client.ts`: `export function barCloseTime(`). So the **last element of every engine input is the newest
closed candle**, and the forming candle never votes. A merged history is cut to its newest run without a hole larger
than 1.5 bar lengths (`market-client.ts`: `export function contiguousTail(`). The engine itself does not drop a bar:
the FVG detector is called with the last bar marked closed (`indicators.ts`: `const FVG_ENGINE_OPTS: FvgOptions = { lastBarClosed: true };`).

**Fixed window.** The production path `scoreSeries` (`scan-pipeline.ts`: `export function scoreSeries(`) — used by
the live scan, the worker, the ledger, catch-up and replay — scores the last `ENGINE_BARS = 1000` bars
(`engine-window.ts`: `export const ENGINE_BARS = 1_000;`;
`scan-pipeline.ts`: `const raw = k.length > ENGINE_BARS ? k.slice(-ENGINE_BARS) : k;`). Recursive indicators (EMA,
ADX, Parabolic SAR, Supertrend) depend on where they start, so a fixed window makes a score reproducible from the same
bars.

**Too little history.** With fewer than `MIN_ENGINE_BARS = 80` bars in the window
(`engine-window.ts`: `export const MIN_ENGINE_BARS = 80;`; `scan-pipeline.ts`: `if (engineBars.length < MIN_ENGINE_BARS) {`)
the series is not usable: no score, every vote missing. Tokenised stocks keep only the bars that overlap the regular
US session (`scan-pipeline.ts`: `export function sessionBars(`) and are muted when a split is detected
(`scan-pipeline.ts`: `if (options.assetClass === "stock" && detectSplit(engineBars)) {`).

**Warm-up and nulls.** Each calculator returns `valid: false` and `value: null` until it has enough bars (the
"Warm-up" column below: the fewest bars with which it returns a valid result, checked on the engine's own test
series). An invalid indicator does not vote and is not counted (section 3.3). Every warm-up is below 80 bars, so on a
usable series all calculators are past warm-up (a result can still be invalid for another reason, for example ADX
on flat prices, where ATR is 0).

**Volume.** `scoreSeries` treats the series as having volume when at least 80 % of its last 200 bars have
volume above 0 (`scan-pipeline.ts`: `return withVolume / tail.length >= 0.8;`) and the provider supplies volume
(`scan-pipeline.ts`: `const volumeAvailable = options.volumeAvailable && hasUsableVolume(engineBars);`). Without
volume, VWAP, OBV, CMF (category "Volume") and MFI are excluded
(`indicators.ts`: `const needsVolume = result.category === "Volume" || result.name.startsWith("MFI");`).

## 2. Shared primitives

| Primitive | Definition (as coded) | Source |
|---|---|---|
| SMA(x, n) | Mean of the last n values; undefined until n finite values are in the window. | `indicators.ts`: `export function sma(` |
| EMA(x, n) | Seed = mean of the first n values at index n − 1; then EMA_t = x_t·k + EMA_{t−1}·(1 − k), k = 2/(n + 1). | `indicators.ts`: `export function ema(` |
| σ(x, n) | Population standard deviation of the last n values: √(Σ(x − mean)² / n). | `indicators.ts`: `export function rollingStdDev(` |
| TR | max(H − L, \|H − C_{t−1}\|, \|L − C_{t−1}\|); the first bar uses H − L. | `indicators.ts`: `function trueRange(` |
| ATR(n) (Wilder) | Seed at index n = mean of TR_1 … TR_n; then ATR_t = (ATR_{t−1}·(n − 1) + TR_t)/n. Needs n + 1 bars. | `indicators.ts`: `export function atr(` |
| ER (efficiency ratio) | ER = \|C_t − C_{t−40}\| / Σ_{i=t−39…t} \|C_i − C_{i−1}\|; 0 when the denominator is 0; null with fewer than 41 bars. | `indicators.ts`: `export function efficiencyRatio(` |

## 3. The 21 calculators

`INDICATORS` lists 21 calculators in this order (`indicators.ts`: `export const INDICATORS: IndicatorFn[] = [`);
`VOTING_SLOT_IDS` maps each to its voting id or to null for the three informational ones
(`indicators.ts`: `export const VOTING_SLOT_IDS`); the 18 voting ids and display names are `VOTING_INDICATORS`
(`scoring-profile.ts`: `export const VOTING_INDICATORS = [`).

Every voter returns a state: **BULLISH (vote +1)**, **BEARISH (vote −1)** or **NEUTRAL (vote 0)**. A rule not met
on either side is 0. "value" is the number the engine records for the indicator.

### 3.1 The 18 voting indicators

<!-- generated:voting-table -->
| Indicator | Bloc | Parameters | Formula | +1 when | −1 when | Valid when | Warm-up (bars) | Source |
|---|---|---|---|---|---|---|---|---|
| SMA 20/50 | Trend | fast = 20, slow = 50 | a = SMA(close, 20), b = SMA(close, 50) on the last bar; SMA(x, n) = (x_t + … + x_{t−n+1}) / n; value = a − b | a > b | a < b | a and b finite | 50 | `indicators.ts`: `export function indSMA(` |
| EMA 9/21 | Trend | fast = 9, slow = 21 | a = EMA(close, 9), b = EMA(close, 21); EMA(x, n): seed = mean of the first n values, then EMA_t = x_t·k + EMA_{t−1}·(1 − k), k = 2 / (n + 1); value = a − b | a > b | a < b | a and b finite | 21 | `indicators.ts`: `export function indEMA(` |
| MACD 12/26/9 | Trend | fast = 12, slow = 26, signal = 9, signalStart = 25 | M = EMA(close, 12) − EMA(close, 26); S = EMA(M, 9) computed on M from bar index 25 on; H = M − S (value); H′ = M′ − S′ on the bar before | M > S and H > H′ | M < S and H < H′ | M, S, M′, S′ finite | 35 | `indicators.ts`: `export function indMACD(` |
| ADX 14 | Trend | period = 14, trendLevel = 25 | up = H_t − H_{t−1}, down = L_{t−1} − L_t; +DM = up if up > down and up > 0, else 0; −DM = down if down > up and down > 0, else 0; S± = sum of the first 14 DM, then S± ← S± − S±/14 + DM; ATR = Wilder ATR(14); +DI = 100·(S+/14)/ATR, −DI = 100·(S−/14)/ATR; DX = 100·\|+DI − −DI\| / (+DI + −DI) (0 when the sum is 0); ADX = mean of the first 14 DX, then ADX_t = (ADX_{t−1}·13 + DX_t)/14 (value) | ADX > 25 and +DI > −DI | ADX > 25 and −DI > +DI | ADX, +DI, −DI finite | 29 | `indicators.ts`: `export function indADX(` |
| Parabolic SAR | Trend | afStart = 0.02, afStep = 0.02, afMax = 0.2 | Start rising with EP = H_0, SAR = L_0, AF = 0.02. Each bar: SAR ← SAR + AF·(EP − SAR). Rising: if L_t < SAR, turn falling with SAR = EP, EP = L_t, AF = 0.02; else if H_t > EP, EP = H_t and AF = min(AF + 0.02, 0.2). Falling: mirror image (H_t > SAR turns rising). SAR is not clamped to the previous bars' range. value = close − SAR | close > SAR | close < SAR | enough bars and SAR finite | 5 | `indicators.ts`: `export function indPSAR(` |
| Ichimoku Cloud | Trend | tenkan = 9, kijun = 26, spanB = 52, displacement = 26 | j = n − 1 − 26 (the bar whose cloud is drawn under the last bar); Tenkan = (HH_9 + LL_9)/2, Kijun = (HH_26 + LL_26)/2, SpanA = (Tenkan + Kijun)/2, SpanB = (HH_52 + LL_52)/2, all at bar j (HH_p / LL_p = highest high / lowest low of the p bars ending at j); top = max(SpanA, SpanB), bottom = min; value = close − (top + bottom)/2 | close > top | close < bottom | j inside the series with a full SpanB window | 78 | `indicators.ts`: `export function indIchimoku(` |
| Supertrend 10/3 | Trend | atrPeriod = 10, multiplier = 3 | basis = (H + L)/2; UB = basis + 3·ATR(10), LB = basis − 3·ATR(10) (Wilder ATR); final upper FU_t = UB if UB < FU_{t−1} or close_{t−1} > FU_{t−1}, else FU_{t−1}; final lower FL_t = LB if LB > FL_{t−1} or close_{t−1} < FL_{t−1}, else FL_{t−1}; direction seeded on the first bar with an ATR (up if close ≥ basis), then up → down when close < FL_t, down → up when close > FU_t; ST = FL_t when up, FU_t when down; value = close − ST | close > ST | close ≤ ST (never neutral when valid) | ST finite and direction seeded | 11 | `indicators.ts`: `export function indSupertrend(` |
| RSI 14 | Mean reversion | period = 14 | change c_i = close_i − close_{i−1} (c ≥ 0 counts as gain); G, L = mean gain and loss of the first 14 changes, then G ← (G·13 + gain)/14, L ← (L·13 + loss)/14; RSI = 50 when G = L = 0, 100 when L = 0, else 100 − 100/(1 + G/L) (value) | RSI ≤ 30 | RSI ≥ 70 | enough bars and RSI finite | 15 | `indicators.ts`: `export function indRSI(` |
| Stochastic 14/3 | Mean reversion | period = 14, smoothD = 3 | %K = 100·(close − LL_14)/(HH_14 − LL_14), 50 when HH_14 = LL_14 (value); %D = SMA(%K, 3) (must exist, does not vote) | %K < 20 | %K > 80 | enough bars; %K and %D finite on the last two bars | 17 | `indicators.ts`: `export function indStoch(` |
| CCI 20 | Trend | period = 20, constant = 0.015 | TP = (H + L + C)/3; m = SMA(TP, 20); MD = mean of \|TP_j − m\| over the last 20 bars; CCI = (TP − m)/(0.015·MD), 0 when MD = 0 (value) | CCI > 100 | CCI < −100 | enough bars and CCI finite | 20 | `indicators.ts`: `export function indCCI(` |
| Williams %R 14 | Mean reversion | period = 14 | %R = −100·(HH_14 − close)/(HH_14 − LL_14), −50 when HH_14 = LL_14 (value) | %R ≤ −80 | %R ≥ −20 | enough bars and %R finite | 14 | `indicators.ts`: `export function indWilliamsR(` |
| Awesome Osc. | Trend | fast = 5, slow = 34 | median = (H + L)/2; AO = SMA(median, 5) − SMA(median, 34) (value); AO′ = AO on the bar before | AO > 0 and AO > AO′ | AO < 0 and AO < AO′ | AO and AO′ finite | 35 | `indicators.ts`: `export function indAO(` |
| MFI 14 | Mean reversion | period = 14 | TP = (H + L + C)/3, MF = TP·volume; P = sum of MF over the last 14 bars with TP_i > TP_{i−1}, N = sum where TP_i < TP_{i−1} (running sums); MFI = 50 when P = N = 0, 100 when N = 0, else 100 − 100/(1 + P/N) (value) | MFI ≤ 20 | MFI ≥ 80 | enough bars, MFI finite, and the series has usable volume | 15 | `indicators.ts`: `export function indMFI(` |
| Bollinger 20/2 | Breakout | period = 20, width = 2 | m = SMA(close, 20), s = population standard deviation of the last 20 closes; upper = m + 2s, lower = m − 2s; value = (close − m)/s (0 when s = 0) | close > upper | close < lower | m and s finite | 20 | `indicators.ts`: `export function indBollinger(` |
| Keltner 20/10 | Breakout | emaPeriod = 20, atrPeriod = 10, width = 2 | m = EMA(close, 20), a = Wilder ATR(10); upper = m + 2a, lower = m − 2a; value = (close − m)/a (0 when a = 0) | close > upper | close < lower | m and a finite | 20 | `indicators.ts`: `export function indKeltner(` |
| VWAP | Flow | sessionMinBars = 3, fallbackBars = 20 | Bars: below a 1-day interval, those since 00:00 UTC of the last bar's day if there are at least 3 ("VWAP (session)"), else the last 20 ("VWAP (20-bar)"); 1-day interval and above: the last 20. VWAP = Σ TP·volume / Σ volume, TP = (H + L + C)/3; value = (close − VWAP)/VWAP | close > VWAP | close < VWAP | Σ volume > 0, VWAP finite, and the series has usable volume | 1 | `indicators.ts`: `export function indVWAP(` |
| OBV | Flow | average = 20, minBars = 21 | OBV_0 = 0; OBV_t = OBV_{t−1} + volume if close rises, − volume if it falls, unchanged otherwise; avg = SMA(OBV, 20); value = OBV − avg | OBV > avg | OBV < avg | enough bars, Σ volume after the first bar > 0, avg finite, and the series has usable volume | 21 | `indicators.ts`: `export function indOBV(` |
| CMF 20 | Flow | period = 20, threshold = 0.05 | MFV = ((C − L) − (H − C))/(H − L)·volume, 0 when H = L; CMF = Σ MFV / Σ volume over the last 20 bars (value) | CMF > 0.05 | CMF < −0.05 | enough bars, Σ volume > 0, CMF finite, and the series has usable volume | 20 | `indicators.ts`: `export function indCMF(` |
<!-- /generated:voting-table -->

### 3.2 The 3 informational calculators (never vote)

<!-- generated:info-table -->
| Indicator | Parameters | Formula | Valid when | Warm-up (bars) | Source |
|---|---|---|---|---|---|
| ATR 14 | period = 14, minValues = 20 | TR = max(H − L, \|H − C_{t−1}\|, \|L − C_{t−1}\|); ATR = Wilder ATR(14) (seed = mean of the first 14 TR, then ATR_t = (ATR_{t−1}·13 + TR_t)/14); percentile = rank / (N − 1), rank = position of the first value ≥ the current ATR among all N finite ATR values sorted ascending (value). Does not vote: percentile < LOW_VOLATILITY_PERCENTILE marks low volatility | enough finite ATR values | 34 | `indicators.ts`: `export function indATR(` |
| Std Dev 20 | period = 20 | σ = population standard deviation of the last 20 closes (value); expanding when σ_t > σ_{t−1}, else compressing. Does not vote | σ finite on the last two bars | 21 | `indicators.ts`: `export function indStdDev(` |
| FVG (imbalance) | minGapAtr = 0.5, maxZones = 24, minModifier = 0.85, maxModifier = 1.15 | Bullish gap at bar t when L_t > H_{t−2}, bearish when H_t < L_{t−2}, kept when its size ≥ 0.5 × ATR (mean true range of up to 14 bars ending at t−1); value = number of gaps not yet filled (at most the 24 most recent). Does not vote: after scoring it only scales the displayed confidence by a factor in [0.85, 1.15] | always valid (context only) | 0 | `indicators.ts`: `export function indFVG(` |
<!-- /generated:info-table -->

ATR 14's percentile drives the low-volatility cap (section 4.5). Fair-value gaps are displayed as context and scale a
display-only confidence after scoring (section 4.6); they never change the score, label or strength.

### 3.3 When a result is excluded

Inside `runConfluence` (`indicators.ts`: `export function runConfluence(`), in this order:
1. An indicator switched off by a custom scoring profile is turned into an informational row ("Disabled by scoring
   profile"), so it neither votes nor counts (`indicators.ts`: `if (enabled && id && !enabled.has(id)) {`).
2. A volume indicator (category "Volume", or a name starting "MFI") is invalid when the series has no usable volume
   (`indicators.ts`: `if (needsVolume && !volumeAvailable) {`).
3. A valid result whose value is not finite is made invalid
   (`indicators.ts`: `const numericFailure = result.valid && result.value !== null && !Number.isFinite(result.value);`).
4. A calculator that throws is invalid ("calculation failed"), filed under the trend bloc
   (`indicators.ts`: `qualityNote: "Excluded: calculation failed for this candle series."`). Its row carries no
   informational flag, so it counts as a voter even when the calculator was ATR 14, Std Dev 20 or FVG (V would then be
   19). This cannot happen on a usable series; it is listed because it is what the code does.

## 4. From votes to the score

### 4.1 Voting blocs and membership

`VOTING_BLOCS` (`indicators.ts`: `export const VOTING_BLOCS: BlocName[] = ["trend", "meanReversion", "breakout", "flow"];`).
Membership is each indicator's `bloc` field:

<!-- generated:blocs-table -->
| Bloc | Members | Count | Weight |
|---|---|---|---|
| trend | SMA 20/50, EMA 9/21, MACD 12/26/9, ADX 14, Parabolic SAR, Ichimoku Cloud, Supertrend 10/3, CCI 20, Awesome Osc. | 9 | 1 |
| meanReversion | RSI 14, Stochastic 14/3, Williams %R 14, MFI 14 | 4 | 1 − g |
| breakout | Bollinger 20/2, Keltner 20/10 | 2 | 1 |
| flow | VWAP, OBV, CMF 20 | 3 | 1 |
<!-- /generated:blocs-table -->

ATR 14, Std Dev 20 and FVG sit in a fifth, non-voting "volatility" bloc.

### 4.2 Evidence floor (suppression)

Let V = the number of voting (non-informational) rows — 18 with the default profile — and v = how many of them are
valid. If v < ⌈V × `MIN_VALID_VOTING_SHARE`⌉ with `MIN_VALID_VOTING_SHARE = 0.7`
(`indicators.ts`: `export const MIN_VALID_VOTING_SHARE = 0.7;`;
`indicators.ts`: `const minValid = Math.ceil(voting.length * MIN_VALID_VOTING_SHARE);`) — that is, fewer than 13 of
18 — the result is **suppressed**: score 0, NEUTRAL, WEAK, all bloc scores 0 and a warning that this is missing
information, not a neutral market (`indicators.ts`: `if (validCount < minValid || (profile && voting.length === 0)) {`).
A custom profile with no voter is also suppressed. A custom profile is suppressed as well when no bloc that takes part
has a weight above 0 — for example only mean-reversion indicators enabled while g = 1 — with the warning "No enabled
voting group has usable weight" (`indicators.ts`: `if (profile && totalWeight === 0) {`).

### 4.3 The trend gate g

`ER_PERIOD = 40`, `ER_GATE_LOW = 0.30`, `ER_GATE_HIGH = 0.60` (`indicators.ts`: `export const ER_PERIOD = 40;`;
`indicators.ts`: `export const ER_GATE_LOW = 0.30;`; `indicators.ts`: `export const ER_GATE_HIGH = 0.60;`).

  g = clamp((ER − 0.30) / (0.60 − 0.30), 0, 1), and g = 0 when ER is null
  (`indicators.ts`: `er === null ? 0 : Math.max(0, Math.min(1, (er - ER_GATE_LOW) / (ER_GATE_HIGH - ER_GATE_LOW)));`).

So g = 0 for ER ≤ 0.30 (mean reversion at full weight), g = 1 for ER ≥ 0.60 (mean reversion weight 0), linear in
between. ER is computed on the engine input (the window), over the last 40 bar-to-bar changes (41 closes).

### 4.4 Bloc score, score and label

For each voting bloc b, over its **valid** members:

  bloc_b = clamp((bull_b − bear_b) / valid_b, −1, 1), and 0 when valid_b = 0
  (`indicators.ts`: `const raw = members.length ? (b - s) / members.length : 0;`);
  w_b = 1 − g for meanReversion, 1 for the other three; a custom profile gives weight 0 to a bloc with no valid member
  (`indicators.ts`: `const weight = profile && members.length === 0 ? 0 : bloc === "meanReversion" ? 1 - trendGate : 1;`).

Only blocs with valid_b > 0 and w_b > 0 take part (`indicators.ts`: `const active = blocs.filter((b) => b.valid > 0 && b.weight > 0);`):

  mean = Σ w_b·bloc_b / Σ w_b (0 if Σ w_b = 0) (`indicators.ts`: `const meanBloc = totalWeight > 0`)
  **score = Math.round(100 × mean)**, an integer from −100 to +100 (`indicators.ts`: `const score = Math.round(100 * meanBloc);`).

`Math.round` rounds halves up (toward +∞): 54.5 → 55, −54.5 → −54. Every bloc that takes part counts once,
whatever its size: nine trend followers are one bloc, not nine votes.

The label uses `NEUTRAL_BAND = 55` and `STRONG_BAND = 70` (`indicators.ts`: `export const NEUTRAL_BAND = 55;`;
`indicators.ts`: `export const STRONG_BAND = 70;`; `indicators.ts`: `if (Math.abs(score) >= NEUTRAL_BAND) {`):

| score | master | strength |
|---|---|---|
| ≥ +70 | BULLISH | STRONG |
| +55 … +69 | BULLISH | MODERATE |
| −54 … +54 | NEUTRAL | WEAK |
| −69 … −55 | BEARISH | MODERATE |
| ≤ −70 | BEARISH | STRONG |

### 4.5 Low-volatility cap

`LOW_VOLATILITY_PERCENTILE = 0.10` (`indicators.ts`: `export const LOW_VOLATILITY_PERCENTILE = 0.10;`). lowVolatility
= ATR 14 is valid and its percentile < 0.10 (`indicators.ts`: `atrResult.value < LOW_VOLATILITY_PERCENTILE`). When
lowVolatility is true and the strength is STRONG, the strength becomes MODERATE; score and direction are unchanged
(`indicators.ts`: `if (lowVolatility && strength === "STRONG" && (options.lowVolatilityCap ?? true)) {`). The cap is
off for FX (`scan-pipeline.ts`: `lowVolatilityCap: options.assetClass !== "fx"`).

### 4.6 After the score (display only)

The FVG modifier m ∈ [0.85, 1.15] (`fvg.ts`: `export function fvgModifier(`; defaults in `fvg.ts`: `export const FVG_DEFAULTS`)
gives confidence = Math.round(|score| × m) (`indicators.ts`: `const confidence = Math.round(Math.abs(score) * fvg.modifier);`).
Warnings (trend gate, exclusions, and blocs disagreeing when blocs with |bloc score| > 0.4 point both ways,
`indicators.ts`: `Math.abs(b.score) > 0.4`) are text only. None of these change score, master or strength.

## 5. Scoring profile

A profile switches voters off; it never changes a weight or a threshold (`scoring-profile.ts`: `export function normalizeScoringProfile(`;
section 3.3 item 1). With all 18 on, the profile is the default and the engine id is the default one. A custom
profile gets its own id: hash64(stableStringify({ base: <default id>, profile }))
(`engine-config.ts`: `if (custom) return hash64(stableStringify({ base: engineConfigId(), profile: custom }));`), so its
ledger rows never mix with the default engine's.

## 6. Recorded per bar

The signal ledger stores, among other fields, the score, label, strength, low-volatility flag, valid count, bull and
bear counts, ER rounded to 3 decimals, the four bloc scores × 100 rounded (order trend, meanReversion, breakout,
flow), and a vote vector of the 18 voters in `VOTING_SLOT_IDS` order (0 bull, 1 bear, 2 neutral, 3 invalid or
disabled) (`scan-pipeline.ts`: `export function voteVector(`; `scan-pipeline.ts`: `export function toLedgerRow(`).

## 7. The config id

The id is a 16-hex FNV-1a hash (two 32-bit lanes, not cryptographic) of the engine's parameters **and** a sample of
its behaviour (`engine-config.ts`: `export function hash64(`):

  configId = hash64(stableStringify({ params: ENGINE_PARAMS, behaviour: behaviourFingerprint() }))
  (`engine-config.ts`: `cachedId = hash64(stableStringify({ params: ENGINE_PARAMS, behaviour: behaviourFingerprint() }));`)

- `hash64(text)`: h1 = 0x811c9dc5, h2 = 0x050c5d1f; for each UTF-16 code unit c at index i:
  h1 = imul(h1 ^ c, 0x01000193) >>> 0, h2 = imul(h2 ^ c ^ (i & 0xff), 0x01000193) >>> 0; result = hex(h1) ‖ hex(h2),
  each zero-padded to 8 digits.
- `stableStringify(value)` (`engine-config.ts`: `export function stableStringify(`): JSON with object keys sorted,
  `undefined` keys left out, numbers rounded to 8 significant digits (`Number(x.toPrecision(8))`), non-finite numbers
  as `null`.
- `ENGINE_PARAMS` (`engine-config.ts`: `export const ENGINE_PARAMS = {`): version, `ENGINE_BARS`, `MIN_ENGINE_BARS`,
  `NEUTRAL_BAND`, `STRONG_BAND`, `MIN_VALID_VOTING_SHARE`, `LOW_VOLATILITY_PERCENTILE`, `ER_PERIOD`, the ER gate, the
  number of indicators (21), the Pattern parameters and the FVG minimum gap. Its exact stableStringify text is in
  section 11.
- `behaviourFingerprint()` (`engine-config.ts`: `export function behaviourFingerprint(`) runs the engine on a fixed
  seeded series of 1,100 hourly bars (`engine-config.ts`: `export function fingerprintSeries(`): `runConfluence` and
  the reversal detector at four cuts (`engine-config.ts`: `const cuts = [120, 260, 410, 600];`) — score, master,
  strength, every bloc and every indicator's name, state, validity and value — plus `scoreSeries` in five variants
  (full series, FX, zero volume, stock, stock with a 2:1 split), of which it keeps score, strength, valid count and
  flags. Its hash for engine 2.4.0 is `be49d3168f0e0c67`.

To reproduce: hash64(stableStringify({ params: <the object in section 11>, behaviour: "be49d3168f0e0c67" }))
= `5c30b5c39f5ba3f2`. The fingerprint itself is reproduced by running the engine; the golden vectors (section 9) give
independent inputs and outputs to check an implementation against.

### 7.1 What the id covers, and what it does not

The id changes when a published parameter in `ENGINE_PARAMS` changes, or when the engine's output on those four cuts
and five variants changes. **It does not necessarily change when a per-indicator threshold changes.** The thresholds
(RSI 30/70, Stochastic 20/80, ADX 25, CCI ±100, CMF ±0.05 and the others in section 3) are literals inside each
indicator's function, not entries of `ENGINE_PARAMS`, and a threshold moves an indicator's state, not its value. The id
therefore moves only if one of the few sampled bars lies between the old and the new threshold. Seven single
threshold edits tried during review (Stochastic 80 → 81, RSI ≥ 70 → > 70, CMF 0.05 → 0.04, CCI 100 → 101, ADX 25 → 26,
Williams −20 → −21, MFI 20 → 21) all left the id at `5c30b5c39f5ba3f2`. Ledger rows are keyed and filtered by the id,
so rows scored under two such variants would be pooled. The code comment that says otherwise is listed in section 10.

What guards the engine meanwhile, without changing the id (all run in `pnpm test`, section 9): the engine-source guard
fails on any change to the scoring code while `ENGINE_VERSION` stays `2.4.0`, so an intended change has to bump the
version, which changes the id; the indicator table test fails when a quoted threshold is edited; the state trace fails
when any indicator changes state on any of 1,021 bars. Making the id itself sensitive to every threshold (recording
per-indicator states in the fingerprint, or moving the thresholds into `ENGINE_PARAMS`) gives a new id and so a new
ledger cohort; it is left to the owner for the next intended engine change.

## 8. Confluence v2 is a separate score

Confluence v2 (`confluence-v2.ts`: `export const V2_ENGINE_VERSION = "cv2-1.0.0";`; its own config id
`f5c94871f16f6673`, `confluence-v2.ts`: `export function v2ConfigId(`) is a second, test score computed beside Classic
and recorded in the ledger so the two can be compared. It is off in the display by default; a setting shows it as one
line in the detail sheet. It averages standardised, clipped inputs of the same 18 indicators per bloc with Classic's
bloc weights, scales the mean by a gain and labels it with hysteresis (enter at ±55, leave below ±40;
`confluence-v2.ts`: `export const V2_ENTER = 55;`; `confluence-v2.ts`: `export const V2_EXIT = 40;`). It is **not** the
voting score described in this document: the list, the Master signal, alerts and paper trades use Classic only, and
its formulas are not part of this document.

## 9. Golden test vectors and the checks

[`docs/scoring-vectors/vectors.json`](scoring-vectors/vectors.json) holds ten seeded, network-free cases: strong uptrend
(g = 1), strong downtrend (STRONG capped by low volatility), range (g = 0), flat prices, a price gap, 40 bars of
warm-up (nulls), 60 bars (below 80: not usable), no volume, 1,100 bars (window of 1,000) and daily bars. Each case has
its bars ([open, high, low, close, volume], bar i opening at t0 + i × interval) and the engine's output on the last
closed bar: every indicator's value, state and vote, the four blocs (bull, bear, neutral, valid, score, weight), ER
and g, score, master and strength. The gap case is a price gap. A time gap (missing bars) is not a case:
`contiguousTail` cuts a series at such a hole before the engine sees it, and inside the engine consecutive elements
are always treated as adjacent bars.

The same file carries two more pins for this engine id:
- **State trace:** every indicator's state (bull, bear, neutral, invalid) on each of the 1,021 bars 80 … 1,100 of the
  engine's fingerprint series, scored on a window of at most 1,000 bars, as a hash with per-indicator counts and
  flips.
- **Engine-source hash:** a hash of the scoring code — `indicators.ts`, `fvg.ts`, `scoring-profile.ts`,
  `engine-window.ts`, `engine-config.ts`, `reversal.ts`, `splits.ts`, and the scoring and session functions of
  `scan-pipeline.ts` and `asset-classes.ts` — with comments and whitespace removed.

What each check in `pnpm test` catches:

| Check | Fails when |
|---|---|
| `scoring-maths.test.mjs` (indicator table) | a quoted parameter or threshold is edited in the code (every rule in section 3 is a verbatim quote of its function); an indicator's bloc, name, order or warm-up changes |
| `scoring-vectors.test.mjs`: vectors | any recorded last-bar output of the ten cases changes (formulas, weights, gate, rounding) |
| `scoring-vectors.test.mjs`: state trace | any indicator changes state on any of the 1,021 bars — a threshold change does, unless no bar lies between the old and new threshold (for example RSI ≥ 70 → > 70 needs a bar at exactly 70) |
| `scoring-vectors.test.mjs`: engine-source guard | the scoring code changes (comments and whitespace aside) while `ENGINE_VERSION` is unchanged; also fails when the vectors were made with another engine version or config id |
| `scoring-maths-doc.test.mjs` | this document's generated tables or block differ from the indicator table, a quoted code fragment is no longer in the code, or the prose outside the quoted code states a different value for a named engine constant, the low-volatility threshold, the gate boundaries or formula, the label bands, the evidence floor or the rounding example |

Of the seven threshold edits in section 7.1, the indicator table test and the engine-source guard catch all seven,
the state trace six (all but RSI ≥ 70 → > 70), and the last-bar vectors one. A comment-only edit to the engine passes
all of them.

- Generator: `apps/confluence/web/src/lib/scoring-vectors.mjs` (seeded Park–Miller generator, + − × ÷ and Math.round
  only), written by `node scripts/gen-scoring-vectors.mjs` (in `apps/confluence/web`). It refuses to re-pin changed
  engine code under the same `ENGINE_VERSION`; with `--refactor` it re-pins only when every vector and the state trace
  are unchanged. Regenerate only after an intended engine change.
- This document's generated parts: `node scripts/gen-scoring-maths-doc.mjs`.

## 10. Code versus comments

This document follows the code. These comments in the code say something different:

1. The file header says the score is "not a headcount of 20 correlated votes"
   (`indicators.ts`: `bloc scores, not a headcount of 20 correlated votes`); the engine has 18 voters (21 calculators).
2. The RSI comment says `>70 overbought, <30 oversold` (`indicators.ts`: `>70 overbought, <30 oversold`); the code votes at
   **≥ 70** and **≤ 30** (`indicators.ts`: `r >= 70 ? "BEARISH" : r <= 30 ? "BULLISH"`).
3. The MACD comment says bullish when the histogram is "expanding"
   (`indicators.ts`: `Bullish when MACD > Signal AND the histogram is expanding.`); the code requires the histogram to
   **rise** (H > H′), which for a negative histogram means shrinking in size.
4. A section header names the mean-reversion bloc (`indicators.ts`: `MEAN-REVERSION BLOC  (8–13, minus breakout members)`);
   CCI 20 and Awesome Osc. in that section are in the **trend** bloc (their category stays "Momentum").
5. The config-id comment says any change to an indicator, band or weight changes the id
   (`engine-config.ts`: `a code change that alters any indicator, band or weight changes the`). It does not for
   per-indicator thresholds (section 7.1).
6. The aggregation comment gives the score as a mean over blocs with at least one valid member
   (`indicators.ts`: `Σw over blocs with ≥1 valid member`); the code also leaves out a bloc whose weight is 0 (g = 1),
   which gives the same result.

## 11. Machine-readable block

Generated and checked by `scoring-maths-doc.test.mjs`.

<!-- generated:machine-block -->
```json scoring-maths
{
 "engine": {
  "version": "2.4.0", "configId": "5c30b5c39f5ba3f2",
  "params": "{\"engineBars\":1000,\"erGate\":[0.3,0.6],\"erPeriod\":40,\"fvg\":{\"minGapAtr\":0.5,\"minGapPct\":0},\"indicatorCount\":21,\"lowVolatilityPercentile\":0.1,\"minEngineBars\":80,\"minValidVotingShare\":0.7,\"neutralBand\":55,\"pattern\":{\"featureBars\":4,\"highExcess\":0.1,\"horizonBars\":6,\"maxHistoryAnchors\":600,\"maxMatches\":40,\"minExcess\":0.02,\"minMatches\":20,\"minSimilarity\":0.72,\"moderateExcess\":0.05,\"snapshotWindow\":180,\"wilsonZ\":1.96},\"strongBand\":70,\"version\":\"2.4.0\"}",
  "behaviour": "be49d3168f0e0c67"
 },
 "aggregation": {
  "votingBlocs": [
   {"bloc":"trend","weight":"1","members":["sma","ema","macd","adx","psar","ichimoku","supertrend","cci","ao"]},
   {"bloc":"meanReversion","weight":"1 - g","members":["rsi","stochastic","williams","mfi"]},
   {"bloc":"breakout","weight":"1","members":["bollinger","keltner"]},
   {"bloc":"flow","weight":"1","members":["vwap","obv","cmf"]}
  ],
  "neutralBand": 55,
  "strongBand": 70,
  "minValidVotingShare": 0.7,
  "minValidVoters": 13,
  "lowVolatilityPercentile": 0.1,
  "erPeriod": 40,
  "erGate": [0.3,0.6],
  "engineBars": 1000,
  "minEngineBars": 80
 },
 "indicators": [
  {"id":"sma","name":"SMA 20/50","bloc":"trend","voting":true,"params":{"fast":20,"slow":50},"bull":"a > b","bear":"a < b","minBars":50,"fn":"indSMA"},
  {"id":"ema","name":"EMA 9/21","bloc":"trend","voting":true,"params":{"fast":9,"slow":21},"bull":"a > b","bear":"a < b","minBars":21,"fn":"indEMA"},
  {"id":"macd","name":"MACD 12/26/9","bloc":"trend","voting":true,"params":{"fast":12,"slow":26,"signal":9,"signalStart":25},"bull":"M > S and H > H′","bear":"M < S and H < H′","minBars":35,"fn":"indMACD"},
  {"id":"adx","name":"ADX 14","bloc":"trend","voting":true,"params":{"period":14,"trendLevel":25},"bull":"ADX > 25 and +DI > −DI","bear":"ADX > 25 and −DI > +DI","minBars":29,"fn":"indADX"},
  {"id":"psar","name":"Parabolic SAR","bloc":"trend","voting":true,"params":{"afStart":0.02,"afStep":0.02,"afMax":0.2},"bull":"close > SAR","bear":"close < SAR","minBars":5,"fn":"indPSAR"},
  {"id":"ichimoku","name":"Ichimoku Cloud","bloc":"trend","voting":true,"params":{"tenkan":9,"kijun":26,"spanB":52,"displacement":26},"bull":"close > top","bear":"close < bottom","minBars":78,"fn":"indIchimoku"},
  {"id":"supertrend","name":"Supertrend 10/3","bloc":"trend","voting":true,"params":{"atrPeriod":10,"multiplier":3},"bull":"close > ST","bear":"close ≤ ST (never neutral when valid)","minBars":11,"fn":"indSupertrend"},
  {"id":"rsi","name":"RSI 14","bloc":"meanReversion","voting":true,"params":{"period":14},"bull":"RSI ≤ 30","bear":"RSI ≥ 70","minBars":15,"fn":"indRSI"},
  {"id":"stochastic","name":"Stochastic 14/3","bloc":"meanReversion","voting":true,"params":{"period":14,"smoothD":3},"bull":"%K < 20","bear":"%K > 80","minBars":17,"fn":"indStoch"},
  {"id":"cci","name":"CCI 20","bloc":"trend","voting":true,"params":{"period":20,"constant":0.015},"bull":"CCI > 100","bear":"CCI < −100","minBars":20,"fn":"indCCI"},
  {"id":"williams","name":"Williams %R 14","bloc":"meanReversion","voting":true,"params":{"period":14},"bull":"%R ≤ −80","bear":"%R ≥ −20","minBars":14,"fn":"indWilliamsR"},
  {"id":"ao","name":"Awesome Osc.","bloc":"trend","voting":true,"params":{"fast":5,"slow":34},"bull":"AO > 0 and AO > AO′","bear":"AO < 0 and AO < AO′","minBars":35,"fn":"indAO"},
  {"id":"mfi","name":"MFI 14","bloc":"meanReversion","voting":true,"params":{"period":14},"bull":"MFI ≤ 20","bear":"MFI ≥ 80","minBars":15,"fn":"indMFI"},
  {"id":"bollinger","name":"Bollinger 20/2","bloc":"breakout","voting":true,"params":{"period":20,"width":2},"bull":"close > upper","bear":"close < lower","minBars":20,"fn":"indBollinger"},
  {"id":"atr","name":"ATR 14","bloc":"volatility","voting":false,"params":{"period":14,"minValues":20},"bull":null,"bear":null,"minBars":34,"fn":"indATR"},
  {"id":"keltner","name":"Keltner 20/10","bloc":"breakout","voting":true,"params":{"emaPeriod":20,"atrPeriod":10,"width":2},"bull":"close > upper","bear":"close < lower","minBars":20,"fn":"indKeltner"},
  {"id":"stddev","name":"Std Dev 20","bloc":"volatility","voting":false,"params":{"period":20},"bull":null,"bear":null,"minBars":21,"fn":"indStdDev"},
  {"id":"vwap","name":"VWAP","bloc":"flow","voting":true,"params":{"sessionMinBars":3,"fallbackBars":20},"bull":"close > VWAP","bear":"close < VWAP","minBars":1,"fn":"indVWAP"},
  {"id":"obv","name":"OBV","bloc":"flow","voting":true,"params":{"average":20,"minBars":21},"bull":"OBV > avg","bear":"OBV < avg","minBars":21,"fn":"indOBV"},
  {"id":"cmf","name":"CMF 20","bloc":"flow","voting":true,"params":{"period":20,"threshold":0.05},"bull":"CMF > 0.05","bear":"CMF < −0.05","minBars":20,"fn":"indCMF"},
  {"id":"fvg","name":"FVG (imbalance)","bloc":"volatility","voting":false,"params":{"minGapAtr":0.5,"maxZones":24,"minModifier":0.85,"maxModifier":1.15},"bull":null,"bear":null,"minBars":0,"fn":"indFVG"}
 ],
 "confluenceV2": {"version":"cv2-1.0.0","configId":"f5c94871f16f6673"}
}
```
<!-- /generated:machine-block -->

This document is published with the repository under its LICENSE (all rights reserved); it grants no licence.

---

Created by rsLozano
