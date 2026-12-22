# 3. Size ranking & confidence model

**Code:** `backend/fitiq/models/ranking.py` (+ `services.py`: `borderline`, `why_not`) · **Type:** decision layer on top of Model 2 (no training)

## What it does
It takes Model 2's probabilities for **every size** of a product and decides:
- the **recommended size**: the highest P(good);
- the **confidence level**: high, medium or low;
- the **alternate size**: a close neighbour ("size up for a more relaxed feel");
- whether the customer is **between sizes**;
- the **tendency** of the recommended size: snug, true to size or roomy;
- **"Why M and not S / L?"** explanations for the neighbouring sizes;
- **borderline zones**: zones that fit at the estimate but could be tight or loose given measurement uncertainty.

In the app, this is the big size badge, "86% likely to fit", the confidence chip, "Why S, not XS / M?", the snug/roomy colours on the fit map, and Tapu's nudges.

## Inputs
- P(too small), P(good), P(too large) for each size (Model 2).
- Measurement confidence (Model 1).
- Per-zone room and comfort windows (Model 5).

## Logic and parameters
| Output | Rule |
|---|---|
| Recommended | argmax P(good) |
| Confidence score | P(good) × (0.75 + 0.25 × measurement confidence) |
| Confidence level | **high** if score ≥ 0.70 and the margin to the 2nd-best size is ≥ 0.10; **medium** if score ≥ 0.50; otherwise **low** |
| Alternate | the best neighbour, if within 0.15 of the best and P(good) ≥ 0.25 |
| Between sizes | an alternate exists and the gap is < 0.08 |
| Tendency | **snug** if P(small) > 0.2 and > 1.5 × P(large); **roomy** the opposite way; otherwise true to size |
| Borderline zone | P(zone outside its window) using SD = √(body σ² + 1 cm² garment tolerance); flagged snug or roomy if ≥ 0.25 |
| Why-not text | for each neighbour: the zone most likely to fail, its room vs the comfort limit, the body estimate ± σ, and the overall probabilities compared |

## Tuning
Thresholds were set on the validation split so that "high" confidence is meaningful and borderline flags appear only when the risk is real (≥ 25%).

## Performance (21,852 test customer–product pairs)
"Right size" here means the size with the highest *true* good-fit probability (the oracle).

| Method | Exact best size | Within one size | Good-fit rate | Size-return rate* |
|---|---|---|---|---|
| Size chart (customer's own pick) | 44.9% | 89.7% | 67.3% | 23.7% |
| Physics rules only | 52.3% | 93.9% | 71.7% | 21.2% |
| **FitIQ** | **55.5%** | **94.9%** | **73.4%** | **20.2%** |
| Oracle (ceiling) | — | — | 84.9% | 13.6% |

\*Expected size-return rate = misfit × 62% + good × 5% (the assumed return propensity).

- **Top two:** the right size is in FitIQ's top two **85.3%** of the time.
- **By capture mode and "usual size" input** (good-fit rate):

| Capture | FitIQ | Size chart | Oracle |
|---|---|---|---|
| Front + side photos | 75.0% | 66.2% | 84.7% |
| Front + side + usual size | **78.4%** | 67.8% | 84.8% |
| Front only | 69.1% | 65.9% | 83.9% |
| Front only + usual size | 77.1% | 70.8% | 87.1% |
| Height & weight only | 63.4% | 66.9% | 84.9% |
| Height & weight + usual size | 77.2% | 69.1% | 85.2% |

**Important finding:** with **height and weight only** (no photos, no usual size), FitIQ is *below* the size chart. The simulated chart shopper knows their own chest within ±3 cm; height and weight alone don't. So the app always asks for photos or a usual size when it can, and marks height-and-weight-only profiles as lower confidence.

- **Cold-start products:** FitIQ 66.3% vs size chart 58.5% good-fit rate.
- **By gender:** men 74.1% vs 67.4%; women 72.0% vs 67.0%.

## Limitations and next steps
Thresholds should be re-tuned on real WA2026 outcomes in Phase 1. The return-propensity constants (62% and 5%) should be replaced with Pantaloons' actual return rates.
