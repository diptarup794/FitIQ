# 7. Fit-outcome simulator (training-data generator)

**Code:** `backend/fitiq/models/simulator.py` · **Type:** a stochastic generative model, not used live in the app

## Why it exists
No public dataset pairs **body measurements + garment measurements + fit outcomes**. The simulator creates realistic training and test data so Models 2–4 can be built and evaluated before Pantaloons' own data is available. In Phase 1, the **WA2026** garment fit data, body fit data and catalogue outcomes replace it.

## How it works
1. **Shoppers.** Each of the 6,068 ANSUR II people becomes a shopper with:
   - **preference:** slim 24%, regular 50%, relaxed 19%, oversized 7%;
   - **capture mode:** front + side photos 55%, front only 15%, height & weight 30%;
   - **hidden personal comfort offsets**, upper and lower body, N(0, 1.5 cm); 50% have a noisy observed history;
   - **body estimates from Model 1,** with realistic photo error. Training shoppers get out-of-fold estimates;
   - **a stated usual size** for 40% of shoppers, fused with the estimate.
2. **Garments deviate from spec.** The model can't see these:
   - a hidden **brand bias** (e.g. Rangmanch −2.2 cm, Ajile +1.8 cm);
   - a per-product bias N(0, 0.8 cm);
   - unit-to-unit variation N(0, 0.7 cm).
3. **True fit is judged on the TRUE body.** For each zone, the logistic probability of being too small or too large is based on:
   - the actual room plus stretch room, against the wearer's comfort window (preference, cut and hidden offset);
   - a temperature τ (circumference 1.0, shoulder 0.7, length 1.4).

   The zones are combined with their weights. Long hems count only 35%, because they can be altered.
4. **The outcome is sampled stochastically,** because people disagree about fit.
5. **Product history:** 300 simulated size-chart shoppers per product generate each product's "runs small / large" rates. New arrivals have none.

## Built deliberately "harder" than the model's view
- The model sees **estimated** bodies; outcomes use **true** bodies.
- Brand, product and unit deviations are hidden.
- Personal offsets are only partly observable.
- Labels are random draws, not deterministic.

## Calibration against reality
The noise level is tuned so that shoppers choosing from a **size chart** get a good-fit rate close to real-world data:

| Source | Good-fit rate with self-selected size |
|---|---|
| **Simulator** | **66.7%** |
| ModCloth (real) | 68.6% |
| RentTheRunway (real) | 73.8% |

## Output volumes
| Split | Customers | Rows (customer × product × size) |
|---|---|---|
| Train | 4,126 | 346,626 |
| Validation, early stopping | 339 | 42,714 |
| Validation, calibration | 389 | 49,014 |
| Test | 1,214 | 152,964 |

Each training customer "tries" about 12 products in every size; validation and test customers try about 18.

## Limitations
It reflects the rules and assumptions built into it. That is exactly why Phase 1 replaces it with real WA2026 data, and why Model 8 checks predictability on real outcomes.
