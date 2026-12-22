# 6. Feedback learning (personal & product)

**Code:** `backend/fitiq/services.py` → `apply_feedback`, `refresh_product_intelligence`, `product_insights` · **Type:** Bayesian updating (online learning, no retraining)

## What it does
It makes FitIQ improve with every purchase, at two levels.

### A. Personal comfort offset (per customer)
When a customer says *"the M was a bit tight at the chest"*, FitIQ updates their **comfort offset** for the upper or lower body: how many cm more (or less) room they like than average. The offset shifts their comfort windows, so every future recommendation changes.

- **State:** for each of `upper` and `lower`, a mean, a variance and a count. The prior is mean 0, SD 1.5 cm, matching the population spread used in the simulator.
- **Observation, from the reported verdict and the actual room that zone had:**
  - **tight / short:** the needed offset is ≥ the room that was too little + 1 cm (observation SD 3 cm);
  - **loose / long:** the needed offset is ≤ the room that was too much − 1 cm (SD 3 cm);
  - **good:** the offset is consistent with the window (SD 2.5 cm).
- **Update:** a conjugate Gaussian (precision-weighted mean), clipped to ±6 cm. Length zones (sleeve, inseam) don't change girth comfort.
- **Effect:** the `offset_upper` and `offset_lower` features in Model 2 and the windows in Model 5. The app immediately shows the before and after ("I'd now recommend L instead of M").
- **Consent:** the outcome is logged for model improvement **only** if the customer gave training consent.

### B. Product fit intelligence (per product)
Consented outcomes are aggregated per product and blended into its fit-feedback rates (too small / good / too large), using Bayesian blending with a prior weight of 20 reviews.

- **Product status:**
  - **runs small** if (too small − too large) > 0.08;
  - **runs large** if it's < −0.08;
  - otherwise **true to size**;
  - **cold start** if there's no history.
- **Effect:**
  - the `prod_small_rate`, `prod_large_rate` and `prod_n` features in Model 2;
  - the return-risk feature `prod_fit_issue_rate`;
  - the admin Insights page.

## Data
Customer feedback from the app: product page, Tapu ("the M was tight at the chest"), and store associates. For new products, the product prior comes from the simulated historical purchases (300 size-chart shoppers per product).

## Why it matters: evidence
On real RentTheRunway data (Model 8), adding **product fit history** lifted macro F1 from 0.366 to 0.480 and AUC from 0.634 to 0.749. Product history was the strongest single signal. Customer history added a further +0.013 F1.

## Performance
The update's direction and size are checked in the smoke test (tight feedback moves the offset up, and the recommendation moves up when warranted). Its contribution can't be measured on the simulated test set, because test customers have no feedback history. **Phase 1:** measure the gain on returning WA2026 customers.
