# Scoring maths — Classic engine 2.4.0 (`5c30b5c39f5ba3f2`)

rsL Confluence Terminal, personal edition by rsLozano. This document states exactly how the **Classic** score of the
terminal is computed: every indicator, its parameters, its formula and its vote rule, how the votes become a score, and
how the engine's identity (config id) is derived. It describes what the **code does**, not what it should do; where a
comment in the code says something different, the difference is listed in section 10.

- Engine version `ENGINE_VERSION = "2.4.0"` (`engine-config.ts:41`); config id `5c30b5c39f5ba3f2` (`engine-config.ts:167-173`).
- All file references are to `apps/confluence/web/src/lib/` at the commit this document was merged with. The
  machine-readable block in section 11 is checked against the live engine by
  `apps/confluence/web/src/lib/scoring-maths-doc.test.mjs`, so the parameters, thresholds and line numbers here
  cannot drift from the code without a failing test.
- Golden test vectors (inputs and exact outputs) are in [`docs/scoring-vectors/vectors.json`](scoring-vectors/vectors.json) (section 9).
- The app shows the same indicator list, parameters and vote rules from the engine's own constants under
  **Scoring profile → Scoring maths**.
- Paper trading only. A score describes closed candles; it is not a forecast and not financial advice.

Notation: O, H, L, C = open, high, low, close of a bar; t = the last bar; x_{t−1} = the bar before; "finite" = a
real number (not NaN or ±∞). Formulas use + − × ÷ and √ only.

## 1. Input: closed candles, a fixed window, warm-up

**Closed candles only.** The data layer removes every bar whose close time is still in the future before the engine
sees the series: `dropUnclosed` sorts by open time and pops bars while `barCloseTime(open) > now`
(`market-client.ts:886-890`; a monthly bar closes at the start of the next UTC month, any other bar at
open + interval, `market-client.ts:873-879`). So the **last element of every engine input is the newest closed
candle**, and the forming candle never votes. A merged history is cut to its newest run without a hole larger than
1.5 bar lengths (`contiguousTail`, `market-client.ts:901-907`). The engine itself does not drop a bar: the FVG
detector is called with `lastBarClosed: true` (`indicators.ts:36`).

**Fixed window.** The production path `scoreSeries` (`scan-pipeline.ts:102-142`) — used by the live scan, the
worker, the ledger, catch-up and replay — scores the last `ENGINE_BARS = 1000` bars (`engine-window.ts:10`,
`scan-pipeline.ts:108`). Recursive indicators (EMA, ADX, Parabolic SAR, Supertrend) depend on where they start, so a
fixed window makes a score reproducible from the same bars.

**Too little history.** With fewer than `MIN_ENGINE_BARS = 80` bars in the window (`engine-window.ts:12`,
`scan-pipeline.ts:111`) the series is not usable: no score, every vote missing. Tokenised stocks keep only the bars
that overlap the regular US session (`sessionBars`, `scan-pipeline.ts:52-55`) and are muted when a split is detected
(`scan-pipeline.ts:121`).

**Warm-up and nulls.** Each calculator returns `valid: false` and `value: null` until it has enough bars (the
"Warm-up" column below: the fewest bars with which it returns a valid result, checked on the engine's own test
series). An invalid indicator does not vote and is not counted (section 3). Every warm-up is below 80 bars, so on a
usable series all calculators are past warm-up (a result can still be invalid for another reason, for example ADX
on flat prices, where ATR is 0).

**Volume.** `scoreSeries` treats the series as having volume when at least 80 % of its last 200 bars have volume
> 0 (`hasUsableVolume`, `scan-pipeline.ts:91-96`) and the provider supplies volume (`scan-pipeline.ts:133`).
Without volume, VWAP, OBV, CMF (category "Volume") and MFI are excluded (`indicators.ts:1166-1174`).

## 2. Shared primitives

| Primitive | Definition (as coded) | Source |
|---|---|---|
| SMA(x, n) | Mean of the last n values; undefined until n finite values are in the window. | `indicators.ts:180-197` |
| EMA(x, n) | Seed = mean of the first n values at index n − 1; then EMA_t = x_t·k + EMA_{t−1}·(1 − k), k = 2/(n + 1). | `indicators.ts:204-216` |
| σ(x, n) | Population standard deviation of the last n values: √(Σ(x − mean)² / n). | `indicators.ts:219-231` |
| TR | max(H − L, \|H − C_{t−1}\|, \|L − C_{t−1}\|); the first bar uses H − L. | `indicators.ts:234-241` |
| ATR(n) (Wilder) | Seed at index n = mean of TR_1 … TR_n; then ATR_t = (ATR_{t−1}·(n − 1) + TR_t)/n. Needs n + 1 bars. | `indicators.ts:244-256` |
| ER (efficiency ratio) | ER = \|C_t − C_{t−40}\| / Σ_{i=t−39…t} \|C_i − C_{i−1}\|; 0 when the denominator is 0; null with fewer than 41 bars. | `indicators.ts:165-173` |

## 3. The 21 calculators

`INDICATORS` lists 21 calculators in this order (`indicators.ts:1043-1066`); `VOTING_SLOT_IDS` maps each to its
voting id or to null for the three informational ones (`indicators.ts:1133-1136`); the 18 voting ids and display
names are `VOTING_INDICATORS` (`scoring-profile.ts:1-11`).

Every voter returns a state: **BULLISH (vote +1)**, **BEARISH (vote −1)** or **NEUTRAL (vote 0)**. A rule not met
on either side is 0. "value" is the number the engine records for the indicator.

### 3.1 The 18 voting indicators

| Indicator | Bloc | Parameters | Formula | +1 when | −1 when | Valid when | Warm-up | Source |
|---|---|---|---|---|---|---|---|---|
| SMA 20/50 | Trend | fast = 20, slow = 50 | a = SMA(close, 20), b = SMA(close, 50) on the last bar; SMA(x, n) = (x_t + … + x_{t−n+1}) / n; value = a − b | a > b | a < b | a and b finite | 50 | `indicators.ts:304` |
| EMA 9/21 | Trend | fast = 9, slow = 21 | a = EMA(close, 9), b = EMA(close, 21); EMA(x, n): seed = mean of the first n values, then EMA_t = x_t·k + EMA_{t−1}·(1 − k), k = 2 / (n + 1); value = a − b | a > b | a < b | a and b finite | 21 | `indicators.ts:321` |
| MACD 12/26/9 | Trend | fast = 12, slow = 26, signal = 9, signalStart = 25 | M = EMA(close, 12) − EMA(close, 26); S = EMA(M, 9) computed on M from bar index 25 on; H = M − S (value); H′ = M′ − S′ on the bar before | M > S and H > H′ | M < S and H < H′ | M, S, M′, S′ finite | 35 | `indicators.ts:342` |
| ADX 14 | Trend | period = 14, trendLevel = 25 | up = H_t − H_{t−1}, down = L_{t−1} − L_t; +DM = up if up > down and up > 0, else 0; −DM = down if down > up and down > 0, else 0; S± = sum of the first 14 DM, then S± ← S± − S±/14 + DM; ATR = Wilder ATR(14); +DI = 100·(S+/14)/ATR, −DI = 100·(S−/14)/ATR; DX = 100·\|+DI − −DI\| / (+DI + −DI) (0 when the sum is 0); ADX = mean of the first 14 DX, then ADX_t = (ADX_{t−1}·13 + DX_t)/14 (value) | ADX > 25 and +DI > −DI | ADX > 25 and −DI > +DI | ADX, +DI, −DI finite | 29 | `indicators.ts:379` |
| Parabolic SAR | Trend | afStart = 0.02, afStep = 0.02, afMax = 0.2 | Start rising with EP = H_0, SAR = L_0, AF = 0.02. Each bar: SAR ← SAR + AF·(EP − SAR). Rising: if L_t < SAR, turn falling with SAR = EP, EP = L_t, AF = 0.02; else if H_t > EP, EP = H_t and AF = min(AF + 0.02, 0.2). Falling: mirror image (H_t > SAR turns rising). SAR is not clamped to the previous bars' range. value = close − SAR | close > SAR | close < SAR | enough bars and SAR finite | 5 | `indicators.ts:457` |
| Ichimoku Cloud | Trend | tenkan = 9, kijun = 26, spanB = 52, displacement = 26 | j = n − 1 − 26 (the bar whose cloud is drawn under the last bar); Tenkan = (HH_9 + LL_9)/2, Kijun = (HH_26 + LL_26)/2, SpanA = (Tenkan + Kijun)/2, SpanB = (HH_52 + LL_52)/2, all at bar j (HH_p / LL_p = highest high / lowest low of the p bars ending at j); top = max(SpanA, SpanB), bottom = min; value = close − (top + bottom)/2 | close > top | close < bottom | j inside the series with a full SpanB window | 78 | `indicators.ts:507` |
| Supertrend 10/3 | Trend | atrPeriod = 10, multiplier = 3 | basis = (H + L)/2; UB = basis + 3·ATR(10), LB = basis − 3·ATR(10) (Wilder ATR); final upper FU_t = UB if UB < FU_{t−1} or close_{t−1} > FU_{t−1}, else FU_{t−1}; final lower FL_t = LB if LB > FL_{t−1} or close_{t−1} < FL_{t−1}, else FL_{t−1}; direction seeded on the first bar with an ATR (up if close ≥ basis), then up → down when close < FL_t, down → up when close > FU_t; ST = FL_t when up, FU_t when down; value = close − ST | close > ST | close ≤ ST (never neutral when valid) | ST finite and direction seeded | 11 | `indicators.ts:544` |
| RSI 14 | Mean reversion | period = 14 | change c_i = close_i − close_{i−1} (c ≥ 0 counts as gain); G, L = mean gain and loss of the first 14 changes, then G ← (G·13 + gain)/14, L ← (L·13 + loss)/14; RSI = 50 when G = L = 0, 100 when L = 0, else 100 − 100/(1 + G/L) (value) | RSI ≤ 30 | RSI ≥ 70 | enough bars and RSI finite | 15 | `indicators.ts:584` |
| Stochastic 14/3 | Mean reversion | period = 14, smoothD = 3 | %K = 100·(close − LL_14)/(HH_14 − LL_14), 50 when HH_14 = LL_14 (value); %D = SMA(%K, 3) (must exist, does not vote) | %K < 20 | %K > 80 | enough bars; %K and %D finite on the last two bars | 17 | `indicators.ts:621` |
| CCI 20 | Trend | period = 20, constant = 0.015 | TP = (H + L + C)/3; m = SMA(TP, 20); MD = mean of \|TP_j − m\| over the last 20 bars; CCI = (TP − m)/(0.015·MD), 0 when MD = 0 (value) | CCI > 100 | CCI < −100 | enough bars and CCI finite | 20 | `indicators.ts:665` |
| Williams %R 14 | Mean reversion | period = 14 | %R = −100·(HH_14 − close)/(HH_14 − LL_14), −50 when HH_14 = LL_14 (value) | %R ≤ −80 | %R ≥ −20 | enough bars and %R finite | 14 | `indicators.ts:689` |
| Awesome Osc. | Trend | fast = 5, slow = 34 | median = (H + L)/2; AO = SMA(median, 5) − SMA(median, 34) (value); AO′ = AO on the bar before | AO > 0 and AO > AO′ | AO < 0 and AO < AO′ | AO and AO′ finite | 35 | `indicators.ts:713` |
| MFI 14 | Mean reversion | period = 14 | TP = (H + L + C)/3, MF = TP·volume; P = sum of MF over the last 14 bars with TP_i > TP_{i−1}, N = sum where TP_i < TP_{i−1} (running sums); MFI = 50 when P = N = 0, 100 when N = 0, else 100 − 100/(1 + P/N) (value) | MFI ≤ 20 | MFI ≥ 80 | enough bars, MFI finite, and the series has usable volume | 15 | `indicators.ts:738` |
| Bollinger 20/2 | Breakout | period = 20, width = 2 | m = SMA(close, 20), s = population standard deviation of the last 20 closes; upper = m + 2s, lower = m − 2s; value = (close − m)/s (0 when s = 0) | close > upper | close < lower | m and s finite | 20 | `indicators.ts:777` |
| Keltner 20/10 | Breakout | emaPeriod = 20, atrPeriod = 10, width = 2 | m = EMA(close, 20), a = Wilder ATR(10); upper = m + 2a, lower = m − 2a; value = (close − m)/a (0 when a = 0) | close > upper | close < lower | m and a finite | 20 | `indicators.ts:826` |
| VWAP | Flow | sessionMinBars = 3, fallbackBars = 20 | Bars: below a 1-day interval, those since 00:00 UTC of the last bar's day if there are at least 3 ("VWAP (session)"), else the last 20 ("VWAP (20-bar)"); 1-day interval and above: the last 20. VWAP = Σ TP·volume / Σ volume, TP = (H + L + C)/3; value = (close − VWAP)/VWAP | close > VWAP | close < VWAP | Σ volume > 0, VWAP finite, and the series has usable volume | 1 | `indicators.ts:884` |
| OBV | Flow | average = 20, minBars = 21 | OBV_0 = 0; OBV_t = OBV_{t−1} + volume if close rises, − volume if it falls, unchanged otherwise; avg = SMA(OBV, 20); value = OBV − avg | OBV > avg | OBV < avg | enough bars, Σ volume after the first bar > 0, avg finite, and the series has usable volume | 21 | `indicators.ts:925` |
| CMF 20 | Flow | period = 20, threshold = 0.05 | MFV = ((C − L) − (H − C))/(H − L)·volume, 0 when H = L; CMF = Σ MFV / Σ volume over the last 20 bars (value) | CMF > 0.05 | CMF < −0.05 | enough bars, Σ volume > 0, CMF finite, and the series has usable volume | 20 | `indicators.ts:954` |

### 3.2 The 3 informational calculators (never vote)

| Indicator | Parameters | Formula | Valid when | Warm-up | Source |
|---|---|---|---|---|---|
| ATR 14 | period = 14, minValues = 20 | TR = max(H − L, \|H − C_{t−1}\|, \|L − C_{t−1}\|); ATR = Wilder ATR(14) (seed = mean of the first 14 TR, then ATR_t = (ATR_{t−1}·13 + TR_t)/14); percentile = rank / (N − 1), rank = position of the first value ≥ the current ATR among all N finite ATR values sorted ascending (value). Does not vote: percentile < LOW_VOLATILITY_PERCENTILE marks low volatility | enough finite ATR values | 34 | `indicators.ts:805` |
| Std Dev 20 | period = 20 | σ = population standard deviation of the last 20 closes (value); expanding when σ_t > σ_{t−1}, else compressing. Does not vote | σ finite on the last two bars | 21 | `indicators.ts:852` |
| FVG (imbalance) | minGapAtr = 0.5, minModifier = 0.85, maxModifier = 1.15 | Bullish gap at bar t when L_t > H_{t−2}, bearish when H_t < L_{t−2}, kept when its size ≥ 0.5 × ATR (mean true range of up to 14 bars ending at t−1); value = number of gaps not yet filled. Does not vote: after scoring it only scales the displayed confidence by a factor in [0.85, 1.15] | always valid (context only) | 0 | `indicators.ts:994` |

ATR 14's percentile drives the low-volatility cap (section 4.5). Fair-value gaps are displayed as context and scale a
display-only confidence after scoring (section 4.6); they never change the score, label or strength.

### 3.3 When a result is excluded

Inside `runConfluence` (`indicators.ts:1157-1196`), in this order:
1. An indicator switched off by a custom scoring profile is turned into an informational row ("Disabled by scoring
   profile"), so it neither votes nor counts (`indicators.ts:1161-1163`).
2. A volume indicator (category "Volume", or a name starting "MFI") is invalid when the series has no usable volume
   (`indicators.ts:1166-1174`).
3. A valid result whose value is not finite is made invalid (`indicators.ts:1165`, `indicators.ts:1175-1182`).
4. A calculator that throws is invalid ("calculation failed"), filed under the trend bloc (`indicators.ts:1184-1195`).

## 4. From votes to the score

### 4.1 Voting blocs and membership

`VOTING_BLOCS = ["trend", "meanReversion", "breakout", "flow"]` (`indicators.ts:1069`). Membership is each
indicator's `bloc` field:

| Bloc | Members | Count | Weight |
|---|---|---|---|
| trend | SMA 20/50, EMA 9/21, MACD 12/26/9, ADX 14, Parabolic SAR, Ichimoku Cloud, Supertrend 10/3, CCI 20, Awesome Osc. | 9 | 1 |
| meanReversion | RSI 14, Stochastic 14/3, Williams %R 14, MFI 14 | 4 | 1 − g |
| breakout | Bollinger 20/2, Keltner 20/10 | 2 | 1 |
| flow | VWAP, OBV, CMF 20 | 3 | 1 |

ATR 14, Std Dev 20 and FVG sit in a fifth, non-voting "volatility" bloc.

### 4.2 Evidence floor (suppression)

Let V = the number of voting (non-informational) rows — 18 with the default profile — and v = how many of them are
valid. If v < ⌈V × `MIN_VALID_VOTING_SHARE`⌉ with `MIN_VALID_VOTING_SHARE = 0.7` (`indicators.ts:100`,
`indicators.ts:1212`) — that is, fewer than 13 of 18 — the result is **suppressed**: score 0, NEUTRAL, WEAK, all bloc
scores 0 and a warning that this is missing information, not a neutral market (`indicators.ts:1221-1241`). A custom
profile with no voter is also suppressed.

### 4.3 The trend gate g

`ER_PERIOD = 40`, `ER_GATE_LOW = 0.30`, `ER_GATE_HIGH = 0.60` (`indicators.ts:160-162`).

  g = clamp((ER − 0.30) / (0.60 − 0.30), 0, 1), and g = 0 when ER is null (`indicators.ts:1244-1246`).

So g = 0 for ER ≤ 0.30 (mean reversion at full weight), g = 1 for ER ≥ 0.60 (mean reversion weight 0), linear in
between. ER is computed on the engine input (the window), over the last 40 bar-to-bar changes (41 closes).

### 4.4 Bloc score, score and label

For each voting bloc b, over its **valid** members (`indicators.ts:1249-1257`):

  bloc_b = clamp((bull_b − bear_b) / valid_b, −1, 1), and 0 when valid_b = 0;
  w_b = 1 − g for meanReversion, 1 for the other three (a custom profile gives weight 0 to a bloc with no valid member).

Only blocs with valid_b > 0 and w_b > 0 take part (`indicators.ts:1259`):

  mean = Σ w_b·bloc_b / Σ w_b (0 if Σ w_b = 0) (`indicators.ts:1268`)
  **score = Math.round(100 × mean)**, an integer from −100 to +100 (`indicators.ts:1269`).

`Math.round` rounds halves up (toward +∞): 54.5 → 55, −54.5 → −54. Every bloc that takes part counts once,
whatever its size: nine trend followers are one bloc, not nine votes.

The label uses `NEUTRAL_BAND = 55` and `STRONG_BAND = 70` (`indicators.ts:124-127`, `indicators.ts:1274-1277`):

| score | master | strength |
|---|---|---|
| ≥ +70 | BULLISH | STRONG |
| +55 … +69 | BULLISH | MODERATE |
| −54 … +54 | NEUTRAL | WEAK |
| −69 … −55 | BEARISH | MODERATE |
| ≤ −70 | BEARISH | STRONG |

### 4.5 Low-volatility cap

`LOW_VOLATILITY_PERCENTILE = 0.10` (`indicators.ts:135`). lowVolatility = ATR 14 is valid and its percentile
< 0.10 (`indicators.ts:1215-1216`). When lowVolatility is true and the strength is STRONG, the strength becomes
MODERATE; score and direction are unchanged. The cap is off for FX (`scan-pipeline.ts:138`,
`indicators.ts:1280-1286`).

### 4.6 After the score (display only)

The FVG modifier m ∈ [0.85, 1.15] (`fvg.ts:221`, `FVG_DEFAULTS` at `fvg.ts:76`) gives confidence =
Math.round(|score| × m) (`indicators.ts:1316`). Warnings (trend gate, exclusions, blocs disagreeing when blocs with
|bloc score| > 0.4 point both ways) are text only. None of these change score, master or strength.

## 5. Scoring profile

A profile switches voters off; it never changes a weight or a threshold (`scoring-profile.ts:16-27`,
`indicators.ts:1161-1163`). With all 18 on, the profile is the default and the engine id is the default one. A custom
profile gets its own id: hash64(stableStringify({ base: <default id>, profile })) (`engine-config.ts:169`), so its
ledger rows never mix with the default engine's.

## 6. Recorded per bar

The signal ledger stores, among other fields, the score, label, strength, low-volatility flag, valid count, bull and
bear counts, ER rounded to 3 decimals, the four bloc scores × 100 rounded (order trend, meanReversion, breakout,
flow), and a vote vector of the 18 voters in `VOTING_SLOT_IDS` order (0 bull, 1 bear, 2 neutral, 3 invalid or
disabled) (`scan-pipeline.ts:188-195`, `scan-pipeline.ts:200-247`).

## 7. The config id

The id is a 16-hex FNV-1a hash (two 32-bit lanes, not cryptographic) of the engine's parameters **and** its
behaviour (`engine-config.ts:74-83`):

  configId = hash64(stableStringify({ params: ENGINE_PARAMS, behaviour: behaviourFingerprint() })) (`engine-config.ts:171`)

- `hash64(text)`: h1 = 0x811c9dc5, h2 = 0x050c5d1f; for each UTF-16 code unit c at index i:
  h1 = imul(h1 ^ c, 0x01000193) >>> 0, h2 = imul(h2 ^ c ^ (i & 0xff), 0x01000193) >>> 0; result = hex(h1) ‖ hex(h2),
  each zero-padded to 8 digits.
- `stableStringify(value)` (`engine-config.ts:86-94`): JSON with object keys sorted, `undefined` keys left out, numbers
  rounded to 8 significant digits (`Number(x.toPrecision(8))`), non-finite numbers as `null`.
- `ENGINE_PARAMS` (`engine-config.ts:47-67`): version, `ENGINE_BARS`, `MIN_ENGINE_BARS`, `NEUTRAL_BAND`,
  `STRONG_BAND`, `MIN_VALID_VOTING_SHARE`, `LOW_VOLATILITY_PERCENTILE`, `ER_PERIOD`, the ER gate, the number of
  indicators (21), the Pattern parameters and the FVG minimum gap. Its exact stableStringify text is in section 11.
- `behaviourFingerprint()` (`engine-config.ts:123-162`) runs the engine on a fixed seeded series of 1,100 hourly bars
  (`fingerprintSeries`, `engine-config.ts:104-119`): `runConfluence` and the reversal detector at cuts 120, 260, 410
  and 600 bars (score, master, strength, every bloc and every indicator's name, state, validity and value), plus
  `scoreSeries` in five variants (full series, FX, zero volume, stock, stock with a 2:1 split). Its hash for engine
  2.4.0 is `be49d3168f0e0c67`.

To reproduce: hash64(stableStringify({ params: <the object in section 11>, behaviour: "be49d3168f0e0c67" }))
= `5c30b5c39f5ba3f2`. The fingerprint itself is reproduced by running the engine; the golden vectors (section 9) give
independent inputs and outputs to check an implementation against.

## 8. Confluence v2 is a separate score

Confluence v2 (`V2_ENGINE_VERSION = "cv2-1.0.0"`, `confluence-v2.ts:36`; its own config id `f5c94871f16f6673`,
`confluence-v2.ts:346-350`) is a second, hidden challenger score computed beside Classic for the ledger to compare. It
averages standardised, clipped inputs of the same 18 indicators per bloc with Classic's bloc weights, scales the mean
by a gain and labels it with hysteresis (enter at ±55, leave below ±40). It is **not** the voting score described in
this document: the list, the Master signal, alerts and paper trades use Classic only, and its formulas are not part of
this document.

## 9. Golden test vectors

[`docs/scoring-vectors/vectors.json`](scoring-vectors/vectors.json) holds ten seeded, network-free cases: strong uptrend
(g = 1), strong downtrend (STRONG capped by low volatility), range (g = 0), flat prices, a price gap, 40 bars of
warm-up (nulls), 60 bars (below 80: not usable), no volume, 1,100 bars (window of 1,000) and daily bars. Each case has
its bars ([open, high, low, close, volume], bar i opening at t0 + i × interval) and the engine's output on the last
closed bar: every indicator's value, state and vote, the four blocs (bull, bear, neutral, valid, score, weight), ER
and g, score, master and strength.

- Generator: `apps/confluence/web/src/lib/scoring-vectors.mjs` (seeded Park–Miller generator, + − × ÷ and Math.round
  only), written by `node scripts/gen-scoring-vectors.mjs` (in `apps/confluence/web`).
- Check: `scoring-vectors.test.mjs` (part of `pnpm test`) recomputes every case with the live engine and fails on any
  difference, or when the engine version or config id differs from the one stored in the file. Regenerate the vectors
  only after an intended engine change.

## 10. Code versus comments

This document follows the code. These comments in the code say something slightly different:

1. `indicators.ts:20-21` speaks of "a headcount of 20 correlated votes"; the engine has 18 voters (21 calculators).
2. `indicators.ts:583` says RSI ">70 overbought, <30 oversold"; the code votes at **≥ 70** and **≤ 30** (`indicators.ts:613`).
3. `indicators.ts:340` says MACD is bullish when the histogram is "expanding"; the code requires the histogram to
   **rise** (H > H′), which for a negative histogram means shrinking in size.
4. `indicators.ts:579` heads the section "MEAN-REVERSION BLOC (8–13, minus breakout members)"; CCI 20 and Awesome
   Osc. in that section are in the **trend** bloc (their category stays "Momentum").
5. `engine-config.ts:13-15` says any change to an indicator, band or weight changes the config id. The id is a hash of
   the published parameters and the engine's output on one fixed series, so a change to a per-indicator threshold
   that does not alter that output keeps the same id (for example, moving Stochastic's 80 to 81 and CMF's 0.05 to 0.04
   leaves `5c30b5c39f5ba3f2` unchanged). The golden vectors and the doc-parity test catch such changes.
6. `indicators.ts:1141-1144` gives the score as a mean over "blocs with ≥1 valid member"; the code also leaves out a
   bloc whose weight is 0 (g = 1), which gives the same result.
7. The user guide says the mean-reversion bloc has no weight "above 0.60"; in the code it has weight 0 **at** 0.60 and above.

## 11. Machine-readable block

Checked against the engine by `scoring-maths-doc.test.mjs` (run it with `--print` to see what the engine exports
today).

```json scoring-maths
{
 "engine": {
  "version": "2.4.0", "configId": "5c30b5c39f5ba3f2",
  "params": "{\"engineBars\":1000,\"erGate\":[0.3,0.6],\"erPeriod\":40,\"fvg\":{\"minGapAtr\":0.5,\"minGapPct\":0},\"indicatorCount\":21,\"lowVolatilityPercentile\":0.1,\"minEngineBars\":80,\"minValidVotingShare\":0.7,\"neutralBand\":55,\"pattern\":{\"featureBars\":4,\"highExcess\":0.1,\"horizonBars\":6,\"maxHistoryAnchors\":600,\"maxMatches\":40,\"minExcess\":0.02,\"minMatches\":20,\"minSimilarity\":0.72,\"moderateExcess\":0.05,\"snapshotWindow\":180,\"wilsonZ\":1.96},\"strongBand\":70,\"version\":\"2.4.0\"}",
  "behaviour": "be49d3168f0e0c67"
 },
 "aggregation": {
  "votingBlocs": [
   {"bloc": "trend", "weight": "1", "members": ["sma", "ema", "macd", "adx", "psar", "ichimoku", "supertrend", "cci", "ao"]},
   {"bloc": "meanReversion", "weight": "1 - g", "members": ["rsi", "stochastic", "williams", "mfi"]},
   {"bloc": "breakout", "weight": "1", "members": ["bollinger", "keltner"]},
   {"bloc": "flow", "weight": "1", "members": ["vwap", "obv", "cmf"]}
  ],
  "neutralBand": 55,
  "strongBand": 70,
  "minValidVotingShare": 0.7,
  "minValidVoters": 13,
  "lowVolatilityPercentile": 0.1,
  "erPeriod": 40,
  "erGate": [0.3, 0.6],
  "engineBars": 1000,
  "minEngineBars": 80
 },
 "indicators": [
  {"id": "sma", "name": "SMA 20/50", "bloc": "trend", "voting": true, "params": {"fast": 20, "slow": 50}, "bull": "a > b", "bear": "a < b", "minBars": 50, "source": "indicators.ts:304"},
  {"id": "ema", "name": "EMA 9/21", "bloc": "trend", "voting": true, "params": {"fast": 9, "slow": 21}, "bull": "a > b", "bear": "a < b", "minBars": 21, "source": "indicators.ts:321"},
  {"id": "macd", "name": "MACD 12/26/9", "bloc": "trend", "voting": true, "params": {"fast": 12, "slow": 26, "signal": 9, "signalStart": 25}, "bull": "M > S and H > H′", "bear": "M < S and H < H′", "minBars": 35, "source": "indicators.ts:342"},
  {"id": "adx", "name": "ADX 14", "bloc": "trend", "voting": true, "params": {"period": 14, "trendLevel": 25}, "bull": "ADX > 25 and +DI > −DI", "bear": "ADX > 25 and −DI > +DI", "minBars": 29, "source": "indicators.ts:379"},
  {"id": "psar", "name": "Parabolic SAR", "bloc": "trend", "voting": true, "params": {"afStart": 0.02, "afStep": 0.02, "afMax": 0.2}, "bull": "close > SAR", "bear": "close < SAR", "minBars": 5, "source": "indicators.ts:457"},
  {"id": "ichimoku", "name": "Ichimoku Cloud", "bloc": "trend", "voting": true, "params": {"tenkan": 9, "kijun": 26, "spanB": 52, "displacement": 26}, "bull": "close > top", "bear": "close < bottom", "minBars": 78, "source": "indicators.ts:507"},
  {"id": "supertrend", "name": "Supertrend 10/3", "bloc": "trend", "voting": true, "params": {"atrPeriod": 10, "multiplier": 3}, "bull": "close > ST", "bear": "close ≤ ST (never neutral when valid)", "minBars": 11, "source": "indicators.ts:544"},
  {"id": "rsi", "name": "RSI 14", "bloc": "meanReversion", "voting": true, "params": {"period": 14}, "bull": "RSI ≤ 30", "bear": "RSI ≥ 70", "minBars": 15, "source": "indicators.ts:584"},
  {"id": "stochastic", "name": "Stochastic 14/3", "bloc": "meanReversion", "voting": true, "params": {"period": 14, "smoothD": 3}, "bull": "%K < 20", "bear": "%K > 80", "minBars": 17, "source": "indicators.ts:621"},
  {"id": "cci", "name": "CCI 20", "bloc": "trend", "voting": true, "params": {"period": 20, "constant": 0.015}, "bull": "CCI > 100", "bear": "CCI < −100", "minBars": 20, "source": "indicators.ts:665"},
  {"id": "williams", "name": "Williams %R 14", "bloc": "meanReversion", "voting": true, "params": {"period": 14}, "bull": "%R ≤ −80", "bear": "%R ≥ −20", "minBars": 14, "source": "indicators.ts:689"},
  {"id": "ao", "name": "Awesome Osc.", "bloc": "trend", "voting": true, "params": {"fast": 5, "slow": 34}, "bull": "AO > 0 and AO > AO′", "bear": "AO < 0 and AO < AO′", "minBars": 35, "source": "indicators.ts:713"},
  {"id": "mfi", "name": "MFI 14", "bloc": "meanReversion", "voting": true, "params": {"period": 14}, "bull": "MFI ≤ 20", "bear": "MFI ≥ 80", "minBars": 15, "source": "indicators.ts:738"},
  {"id": "bollinger", "name": "Bollinger 20/2", "bloc": "breakout", "voting": true, "params": {"period": 20, "width": 2}, "bull": "close > upper", "bear": "close < lower", "minBars": 20, "source": "indicators.ts:777"},
  {"id": "atr", "name": "ATR 14", "bloc": "volatility", "voting": false, "params": {"period": 14, "minValues": 20}, "bull": null, "bear": null, "minBars": 34, "source": "indicators.ts:805"},
  {"id": "keltner", "name": "Keltner 20/10", "bloc": "breakout", "voting": true, "params": {"emaPeriod": 20, "atrPeriod": 10, "width": 2}, "bull": "close > upper", "bear": "close < lower", "minBars": 20, "source": "indicators.ts:826"},
  {"id": "stddev", "name": "Std Dev 20", "bloc": "volatility", "voting": false, "params": {"period": 20}, "bull": null, "bear": null, "minBars": 21, "source": "indicators.ts:852"},
  {"id": "vwap", "name": "VWAP", "bloc": "flow", "voting": true, "params": {"sessionMinBars": 3, "fallbackBars": 20}, "bull": "close > VWAP", "bear": "close < VWAP", "minBars": 1, "source": "indicators.ts:884"},
  {"id": "obv", "name": "OBV", "bloc": "flow", "voting": true, "params": {"average": 20, "minBars": 21}, "bull": "OBV > avg", "bear": "OBV < avg", "minBars": 21, "source": "indicators.ts:925"},
  {"id": "cmf", "name": "CMF 20", "bloc": "flow", "voting": true, "params": {"period": 20, "threshold": 0.05}, "bull": "CMF > 0.05", "bear": "CMF < −0.05", "minBars": 20, "source": "indicators.ts:954"},
  {"id": "fvg", "name": "FVG (imbalance)", "bloc": "volatility", "voting": false, "params": {"minGapAtr": 0.5, "minModifier": 0.85, "maxModifier": 1.15}, "bull": null, "bear": null, "minBars": 0, "source": "indicators.ts:994"}
 ],
 "confluenceV2": {"version": "cv2-1.0.0", "configId": "f5c94871f16f6673"}
}
```
