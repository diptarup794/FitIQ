# 8. Real-world validation model (RentTheRunway & ModCloth)

**Code:** `scripts/04_train_realworld.py` · **Artefact:** `models/realworld_rtr.cbm` · **Report:** `reports/realworld_metrics.json` · **Type:** CatBoost multiclass. **Evidence only; not used live.**

## What it does
It trains a fit classifier (too small / fit / too large) on **real customer reviews**, to answer two questions:
1. How predictable are real fit outcomes from body attributes and the chosen size?
2. How much do **product fit history** ("runs small") and **customer history** add?

These datasets have **no garment measurements**, so this model can't be used on the Pantaloons catalogue. It justifies the feedback-learning design (Model 6) and the product and customer features in Model 2.

## Data
| Dataset | Rows | Split | Labels (test) |
|---|---|---|---|
| **RentTheRunway** | 192,544 (154,094 train / 38,450 test) | **Temporal**: test = the most recent 20% of reviews (after 2017-07-01) | good 72.9%, small 14.5%, large 12.7% |
| **ModCloth** | 82,790 (66,085 train / 16,705 test) | **Grouped by customer** (no customer in both) | good 68.6%, small 15.7%, large 15.7% |

**PII handling:** usernames, review text and summaries are dropped; user IDs are salted-hashed.

## Features
**RentTheRunway:**
- **Body:** `height, weight, bmi, bust_band, cup, age`.
- **Chosen size:** `size`.
- **Context (categorical):** `body_type, category, occasion`.
- **Engineered product history:** `item_prev_n, item_prev_mean_size, item_prev_small_rate, item_prev_large_rate, size_minus_item_mean`.
- **Engineered customer history:** `user_prev_n, user_prev_mean_size, user_prev_small_rate, user_prev_large_rate, size_minus_user_mean`.

**ModCloth:**
- **Body:** `height, bust_band, cup, waist_in, hips_in`.
- **Chosen size:** `size`.
- **Context:** `category, length_fb`.
- **Product history:** `item_n, item_small, item_large, item_mean_size, size_minus_item_mean`.

## Engineered features: leakage control
- **RentTheRunway:** history features are **expanding statistics over strictly earlier reviews** (time-sorted cumulative sums, minus the current row), so no future information leaks in.
- **ModCloth:** there are no dates, so item statistics are computed on the training set only, with **leave-one-out** for training rows so a row never sees its own label.
- **BMI:** weight ÷ height².

## Tuning
CatBoost multiclass: 1,200 iterations, depth 7, learning rate 0.08, **class weights** inversely proportional to frequency (to counter the 70% "fit" majority).

## Performance
**RentTheRunway (temporal test, 38,450):**
| Features | Macro F1 | Balanced accuracy | AUC (OvR macro) |
|---|---|---|---|
| Majority class ("always fit") | 0.281 | 0.333 | 0.500 |
| Body + chosen size | 0.366 | 0.473 | 0.634 |
| + product fit history | 0.480 | 0.593 | 0.749 |
| **+ product & customer history (full)** | **0.494** | **0.602** | **0.758** |

- **Returning customers:** macro F1 0.497, AUC 0.758.
- **New customers:** macro F1 0.488, AUC 0.758.
- **Top features:**
  1. `item_prev_large_rate` 12.9
  2. `item_prev_small_rate` 12.0
  3. `size_minus_item_mean` 7.8
  4. `item_prev_n` 7.4
  5. `size` 6.6
  6. `item_prev_mean_size` 5.6
  7. age 5.4
  8. bmi 4.8
  9. occasion 4.8

**ModCloth (customer-grouped test, 16,705):**
| Features | Macro F1 | Balanced accuracy | AUC |
|---|---|---|---|
| Body + chosen size | 0.452 | 0.495 | 0.662 |
| + product fit history | 0.405 | 0.427 | 0.646 |

## Takeaways
1. **Real fit labels are noisy.** Self-reported reviews give a much lower ceiling than the simulator (macro F1 about 0.5 vs 0.8). Expect lower absolute scores on real data.
2. **Product fit history is the strongest real signal** (RentTheRunway: +0.11 F1, +0.12 AUC). This is why FitIQ learns "runs small / large" per product.
3. **Results depend on the dataset.** On ModCloth, static product history didn't help, likely because there's no temporal ordering and items are sparse. Validate on Pantaloons' own WA2026 data before relying on any single feature.
