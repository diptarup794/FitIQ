# 4. Return-risk model

**Code:** `backend/fitiq/models/return_risk.py` · **Training:** `scripts/03_train_fit_models.py` (return-risk section) · **Artefact:** `models/return_risk.joblib`

## What it does
It predicts the probability that an **order** (a customer, a product and the size they actually chose) will be **returned for size reasons**.

In the app, it flags risky choices, e.g. a customer picking a size other than the recommended one, or a low-confidence profile. It is the basis for checkout nudges and the return-cost view.

## Features (12)
| Feature | Type | Meaning |
|---|---|---|
| `category`, `fit_type` | categorical | Product type and cut |
| `capture_mode` | categorical | How the body was measured |
| `p_good` | engineered | Model 2 P(good) for the **chosen** size |
| `p_misfit_max` | engineered | max(P(small), P(large)) for the chosen size |
| `rec_p_good` | engineered | P(good) of the **recommended** size |
| `abs_size_delta` | engineered | How many sizes away from the recommendation the choice is |
| `followed_recommendation` | engineered | 1 if chosen = recommended |
| `sig_mean` | numeric | Measurement uncertainty |
| `stretch` | numeric | Fabric stretch |
| `prod_fit_issue_rate` | numeric | 1 − the product's historical good-fit rate |
| `has_history` | numeric | Whether the customer has given fit feedback before |

## Data
- **Simulated orders.** For each customer and product, the chosen size is:
  - the recommendation 40% of the time;
  - the size-chart pick 45% of the time;
  - a size next to the chart pick 15% of the time.
- **Outcome:** sampled on the **true** body. A return happens with probability 62% if the fit was a misfit, and 5% if it was a good fit.
- **Volumes:** 13,104 training orders (from the validation customers) and 21,852 test orders (test customers). The base return rate is 24.0%.

## Tuning
- **CatBoost:** 600 iterations, depth 5, learning rate 0.05, L2 regularisation 6.
- **Monotonic constraints:**
  - risk goes **down** with `p_good` and `followed_recommendation`;
  - risk goes **up** with `p_misfit_max`, `abs_size_delta` and `prod_fit_issue_rate`.

## Performance (21,852 test orders)
| Metric | Value |
|---|---|
| ROC AUC | 0.666 |
| PR AUC | 0.386 (base rate 0.240) |
| Brier | 0.170 |
| Calibration error (ECE) | **0.007** (well calibrated) |
| Return rate among the riskiest 10% | **48.5%** (2× the average) |
| Baseline AUC: 1 − P(good) alone | 0.669 |
| Baseline AUC: product fit-issue rate alone | 0.568 |
| Return rate when the recommendation was followed | **19.8%** |
| Return rate when it was not followed | **30.9%** |

**Honest reading:** the model is well calibrated and useful for ranking orders by risk. Its ranking ability, however, is about the same as using "1 − P(good)" directly, because in simulation the return depends almost entirely on fit. Its value will grow with real signals the simulator lacks: past returns, channel, discounts, reason codes.

## Limitations and next steps
Phase 1 retrains it on **real orders with return and exchange reason codes**, adding customer return history, price/discount and channel.
