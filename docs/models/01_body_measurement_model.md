# 1. Body measurement model

**Code:** `backend/fitiq/models/body.py` · **Training:** `scripts/02_train_body_model.py` · **Artefact:** `models/body_model.joblib` · **Report:** `reports/body_model_metrics.json`

## What it does
It converts what the camera observed (or just height and weight) into **8 tape-measure body measurements**, each with an **80% range** and a confidence score:

`chest, waist, hip, shoulder (biacromial), sleeve, inseam, neck, thigh`

It also corrects the systematic errors of photographing a clothed body: clothing thickness, and the fact that a torso cross-section is not an ellipse. This is the "measurement calibration" step.

In the app, it powers the **Fit Profile** ("chest 97 cm, range 92–101"), and its ranges feed the fit model as uncertainty.

## Three variants (chosen automatically)
| Variant | When | Features |
|---|---|---|
| `photo_fs` | Front + side photos | base + front + side (13) |
| `photo_f` | Front photo only | base + front (10) |
| `basic` | Skip photos | base (3) |

## Features
| Group | Feature | Meaning |
|---|---|---|
| Base | `height` | Self-reported height (cm) |
| | `weight` | Optional (kg); missing for 35% of training rows to teach the model to cope |
| | `is_male` | Gender |
| Front view | `f_chest_w`, `f_waist_w`, `f_hip_w` | Silhouette widths (cm) |
| | `f_shoulder_w` | Deltoid width (cm) |
| | `arm_len`, `troch_h`, `acromial_h` | Arm length, hip-joint height, shoulder height |
| Side view | `s_chest_d`, `s_waist_d`, `s_hip_d` | Silhouette depths (cm) |

## Data
- **ANSUR II:** 6,068 people (4,082 men, 1,986 women) with tape-measured dimensions. The fields are converted from mm to cm and renamed (e.g. `chestcircumference` → `chest`, `buttockcircumference` → `hip`, `crotchheight` → `inseam`).
- **Split:** 80% train / 20% test (1,214 people), stratified by gender. Within training, 15% of people are held out for interval calibration.

## Engineered features: simulated camera observations
There is no public dataset of photos paired with tape measurements, so the training inputs are **simulated observations** made from the true ANSUR breadths and depths (`simulate_observations`):

| Effect | Simulation |
|---|---|
| Clothing thickness | + U(0.5, 3.0) cm on widths, + U(0.5, 3.5) cm on depths |
| Camera / pose error | × N(1, 3.5%) on widths, × N(1, 4.5%) on depths, × N(1, 2.5%) on lengths |
| Self-reported height | + N(0, 1 cm) |
| Weight | + N(0, 1.5 kg); 35% missing |

Each training person is augmented **4×** with fresh noise, and calibration people 3×.

Optional fusion: if a shopper states their **usual size** ("I wear M"), the implied measurement (SD 3.5 cm) is combined with the estimate by precision-weighting (`fuse_known_size`).

## Algorithm and tuning
- **CatBoost regressor** with `MultiQuantile` loss at quantiles **0.1, 0.5 and 0.9**: one model per variant × measurement, so 24 models.
- **Hyperparameters:** 700 iterations, depth 6, learning rate 0.06.
- **Split-conformal calibration** of the 80% interval: on held-out people, compute a scale factor `k` so the interval really covers 80%.
- **At inference:**
  - the interval is widened by `1 / photo quality`;
  - sigma = half-width ÷ 1.2816;
  - confidence = 1 − (relative width ÷ 0.25), clipped to 0.05–0.99.

## Performance (1,214 held-out people)
Average absolute error in cm (MAE), and the share of true values inside the 80% range:

| Measurement | Front + side | Front only | Height & weight | 80% range coverage (front + side) |
|---|---|---|---|---|
| Chest | **2.58** | 3.07 | 4.36 | 80.4% |
| Waist | **2.54** | 3.36 | 5.74 | 80.0% |
| Hip | **2.04** | 2.27 | 3.53 | 79.1% |
| Shoulder | 1.07 | 1.08 | 1.20 | 80.8% |
| Sleeve | 1.04 | 1.04 | 1.48 | 78.7% |
| Inseam | 1.47 | 1.49 | 1.93 | 81.1% |
| Neck | 1.26 | 1.27 | 1.45 | 78.0% |
| Thigh | 1.90 | 2.15 | 2.86 | 81.6% |

- **Relative error (front + side):** 1.8–3.1% (MAPE). 90% of chest errors are under 5.4 cm.
- **Against a naive geometry baseline** (ellipse from width + depth), chest error is **12.2 cm**, so calibration matters.
- **Fairness (chest / waist / hip MAE, front + side):**
  - men 2.51 / 2.56 / 2.01; women 2.73 / 2.51 / 2.09;
  - Asian 2.34 / 2.70 / 2.11 (n = 40); Black 2.64 / 2.70 / 2.17; Hispanic 2.84 / 2.57 / 2.16; White 2.54 / 2.49 / 1.98.

## Limitations and next steps
- **Population:** ANSUR is US military personnel. Indian body proportions are under-represented (only 40 Asian people in the test set).
- **Inputs are simulated,** not real photos.
- **Phase 1:**
  - recalibrate with Pantaloons' **WA2026 body fit data** for Indian body types;
  - validate against real photos taken with tape measurements, from consenting customers and fit sessions;
  - learn the clothing and camera noise from real captures.
