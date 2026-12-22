# 2. Garment fit model (core of the size engine)

**Code:** `backend/fitiq/models/fit_model.py`, `backend/fitiq/models/features.py` · **Training:** `scripts/03_train_fit_models.py` · **Artefact:** `models/fit_model.joblib`

## What it does
For one **customer × product × size**, it predicts three calibrated probabilities:

`P(too small) · P(good fit) · P(too large)`

Every product page scores every size with it. These scores drive the recommended size, the "% likely to fit" figure, the explanations (SHAP drivers) and the return-risk model.

## Architecture
- **Two binary CatBoost classifiers:** "too small vs rest" and "too large vs rest". This is ordinal by design.
- **Monotonic constraints** on every room/ease feature. More room can never make a size more likely to be too small, or less likely to be too large. That keeps predictions physically sensible on unseen garments and stops the model learning quirks from noisy labels.
- **Isotonic calibration** of each head on a separate group of held-out customers.
- **Combination:** P(good) = 1 − P(small) − P(large), renormalised if the two heads overlap (the sum is capped at 0.98).
- **Fallback:** the pure rules model (`rules_proba`), used when the ML model is unavailable.

## Features (46)
**Categorical (8):** `category, group (top_woven/top_knit/bottom/dress), fit_type (slim/regular/relaxed/oversized), fabric, brand, gender, preference, capture_mode`

**Numeric:**
| Group | Features | Meaning |
|---|---|---|
| Garment | `stretch`, `size_index` | Fabric stretch fraction; position in the size run |
| Body | `body_chest, body_waist, body_hip, body_shoulder` | Estimated body measurements (from Model 1) |
| Uncertainty | `sig_chest, sig_waist, sig_hip, sig_mean` | Measurement uncertainty (SD, cm) |
| Personal | `offset_upper, offset_lower` | Learned comfort offsets from the customer's past feedback (Model 6) |
| Product history | `prod_small_rate, prod_large_rate, prod_n` | How earlier shoppers found this product's sizing |
| **Engineered: room** | `ease_<region>` × 7 | Garment measurement − body measurement (cm) |
| **Engineered: relative room** | `rel_ease_<region>` × 7 | Room ÷ body measurement |
| **Engineered: rule position** | `rule_pos_<region>` × 7 | Where the room sits in this wearer's comfort window: −1 = tight edge, 0 = centre, +1 = loose edge |

Regions: `chest, waist, hip, shoulder, sleeve, thigh, inseam`. Only the regions relevant to the category are filled (e.g. jeans: waist, hip, thigh, inseam); the rest are missing.

## Engineered features in detail
- **Room (ease)** = garment spec at that size − estimated body measurement.
- **Stretch room** = garment × stretch × 0.35 (the usable share of stretch). It applies to circumference regions only.
- **Comfort window** (from the rules engine, Model 5) is set by:
  - garment group and region;
  - the wearer's preference (slim → oversized);
  - the garment's own cut (an oversized tee is meant to be loose);
  - the personal comfort offset.
- **rule_pos** = (room + stretch room/2 − window centre) ÷ (window half-width). This is the physics prior given to the ML model as a feature; the model learns corrections on top of it.

## Data
- **Customers:** ANSUR II bodies turned into simulated shoppers (see Model 7). Each has:
  - a preference, a capture mode and a hidden comfort offset;
  - body estimates that are **out-of-fold**: the body model never saw that person, so the fit model learns from realistic measurement error.
- **Catalogue:** the demo catalogue of men's and women's shirts, tees, kurtas, jeans, chinos, tops and dresses, with per-size garment measurements graded from ANSUR. New-arrival products have no feedback history (cold start).
- **Labels:** sampled outcomes (too small / good / too large), judged by the simulator on the **true** body.
- **Splits by person:**

| Split | Customers | Rows (customer × product × size) |
|---|---|---|
| Train | 4,126 | 346,626 |
| Validation, early stopping | 339 | 42,714 |
| Validation, calibration | 389 | 49,014 |
| Test (body model's held-out people) | 1,214 | 152,964 |

## Tuning
- **CatBoost:** 900 iterations, depth 6, learning rate 0.08, L2 regularisation 5, Logloss.
- **Early stopping:** 80 rounds on the early-stopping validation set (best model kept).
- **Isotonic calibration** on a separate calibration set.
- **Baselines trained for comparison:**
  - unconstrained CatBoost multiclass;
  - logistic regression (one-hot + impute);
  - physics rules only;
  - the oracle (the simulator's true probabilities, which is the ceiling).

## Performance (test set, 152,964 rows)
| Model | Macro F1 | Accuracy | Log loss | Brier | Calibration error (ECE, P(good)) |
|---|---|---|---|---|---|
| **FitIQ (monotone + isotonic)** | **0.796** | **80.3%** | 0.482 | 0.280 | **0.007** |
| CatBoost multiclass (unconstrained) | 0.797 | 80.5% | 0.479 | 0.279 | 0.005 |
| Logistic regression | 0.788 | 79.6% | 0.529 | 0.297 | 0.046 |
| Physics rules only | 0.759 | 77.8% | 0.567 | 0.324 | 0.079 |
| Oracle (ceiling) | 0.875 | 87.9% | 0.321 | 0.182 | 0.003 |

**Per class (FitIQ):**
| Class | Precision | Recall | F1 |
|---|---|---|---|
| Too small | 0.847 | 0.869 | 0.858 |
| Good | 0.696 | 0.670 | 0.683 |
| Too large | 0.845 | 0.847 | 0.846 |

**Results by group (macro F1, FitIQ vs rules):**
| Group | FitIQ | Rules |
|---|---|---|
| Established products | 0.799 | 0.760 |
| Cold-start (new) products | 0.768 | 0.748 |
| Front + side photos | 0.811 | 0.772 |
| Front photo only | 0.789 | 0.754 |
| Height & weight only | 0.771 | 0.738 |
| Men | 0.796 | — |
| Women | 0.791 | — |

**Physics check:** adding +2 cm of room to every region causes **0% violations**: P(small) never rises and P(large) never falls.

**Top drivers (feature importance):**
1. `rule_pos_chest` 20.8
2. `rule_pos_waist` 12.4
3. `size_index` 7.7
4. `body_hip` 5.5
5. `body_waist` 4.3
6. `body_shoulder` 4.3
7. `rule_pos_shoulder` 4.1
8. `sig_chest` 4.0
9. `sig_hip` 3.8
10. `sig_waist` 3.3

Then follow stretch, product feedback rates, preference and brand.

**Why monotone when the unconstrained model scores the same:** accuracy is equal within 0.1 pt, but the monotone model is guaranteed physically consistent. That matters for explanations, for unseen garments, and for trust.

## Explanations
Per-prediction SHAP values from both heads are grouped by concept (chest room, waist room, your past feedback, brand sizing, measurement uncertainty…). They are shown as "what drove this", with the direction (tighter or looser).

## Limitations and next steps
- **The labels are simulated.** Phase 1 retrains on WA2026 garment fit data and real return and exchange outcomes.
- **Garment specs come from the demo grading.** Real tech-pack measurements replace them in Phase 1.
