# 5. Fit rules engine (physics / domain knowledge)

**Code:** `backend/fitiq/fit_rules.py` · **Type:** deterministic rules (no training)

## What it does
It encodes garment-fit knowledge in code:
- which body zones matter for each category;
- how sizes are graded;
- how much **room (ease)** each zone needs to feel comfortable, for each cut and wearer preference.

**Where it's used:**
1. **Model 2 features:** the `rule_pos_*` features. These are the physics prior the ML model corrects.
2. **Explanations and fit map:** the per-zone verdict (good / tight / loose / short / long), the room in cm and the comfortable range. These are the numbered fit tags on the 3D model.
3. **Cold-start fallback:** `rules_proba` when no ML model is available.
4. **The simulator** (Model 7) uses the same windows to generate "true" outcomes.

## Knowledge encoded
**Category → zones used for fit**
| Category | Zones |
|---|---|
| Men's shirts | chest, waist, shoulder, sleeve |
| Men's T-shirts & polos | chest, shoulder |
| Men's kurtas | chest, shoulder, sleeve |
| Jeans / chinos (men's and women's) | waist, hip, thigh, inseam |
| Women's kurtas | chest, waist, hip, shoulder |
| Women's tops | chest, waist, shoulder |
| Dresses | chest, waist, hip |

**Size grading:** body measurements each size is graded for.
- Men's tops XS–3XL: chest 86→121 cm.
- Men's bottoms 28–40: waist 74→104 cm.
- Women's tops XS–3XL: chest 80→114 cm.
- Women's bottoms 26–38: waist 68→98 cm.

These are graded from ANSUR II regressions on the primary measurement.

**Comfort ease windows (regular preference, cm)**, e.g.:
| Group | Chest | Waist | Hip | Shoulder |
|---|---|---|---|---|
| Woven tops | 6 to 19 | 2 to 32 | 2 to 26 | 0.5 to 8.5 |
| Knit tops | 1.5 to 14 | −1 to 32 | 0 to 28 | −0.5 to 8 |
| Bottoms | — | −3.5 to 5 | 0 to 12 | — |

Thigh for bottoms is 0 to 14 cm.

**Shifts applied to the window:**
- **Preference** (slim → oversized): e.g. tops chest −3 / 0 / +4 / +10 cm, weighted 0.6.
- **Garment cut:** 85% of the cut's design ease is accepted, so an oversized tee is *meant* to be roomy.
- **Personal comfort offset:** learned from feedback (Model 6).
- **Stretch:** 35% of fabric stretch counts as extra comfortable room on circumference zones.

**Zone weights** (for combining zones into an overall verdict):
- chest 1.0, hip 0.85, waist 0.75, shoulder 0.7, thigh 0.55;
- sleeve 0.3, inseam 0.3;
- long hems are down-weighted further, because they can be altered.

## Performance as a standalone model (simulated test set)
| Metric | Rules only | FitIQ ML |
|---|---|---|
| Macro F1 | 0.759 | 0.796 |
| Good-fit rate when recommending | 71.7% | 73.4% |
| Calibration error | 0.079 | 0.007 |

On its own, the rules engine already beats the size chart (67.3% good fit). The ML model adds calibration and learns brand, product and personal corrections.

## Tuning and next steps
The windows came from apparel-industry ease guidelines and were sanity-checked so that size-chart shoppers in the simulator get real-world good-fit rates. **Phase 1:** re-derive the windows and grading from **WA2026 garment fit data** (tech packs and fit-session notes) for each Pantaloons brand and category.
