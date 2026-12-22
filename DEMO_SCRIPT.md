# FitIQ: 5-minute judge demo script

**Before you go on stage**
0. Logins (dummy): customer `Aarav` / `9000000001`; staff `EMP1002` / `1234` (Park Street, Kolkata); admin `ADMIN01` / `admin@123`. Use separate browser windows (or one incognito) to show customer, staff and admin side by side. **Reset demo data** is on the admin dashboard.
1. `./run.sh`, then open `http://localhost:8000`. Click **reset demo** on the home page, or `POST /api/demo/reset`.
2. Have 2–4 full-body photos of a teammate ready on the laptop: front, side, back, 45°. Use fitted clothes, a plain wall, head to feet in frame, arms slightly out.
3. Optional: put the laptop and a phone on the same Wi-Fi, so the phone can scan QR codes (`run.sh` prints the LAN URL).
4. Keep a screen recording of the full flow as a backup.

---

### 1 · Photos → Fit Profile (60 s)
- Home → **Create my Fit Profile**. Tick consent and point out the three separate consents. Enter height.
- Upload the photos (**Upload from gallery** auto-detects each view). Each slot shows the **quality check** live.
  - *Show a retake:* upload one bad photo (sitting, cropped, or two people). FitIQ rejects it with a concrete tip.
- Toggle **Show silhouette**: "the photo is discarded; this is all we keep on screen. No raw image is stored."
- **Estimate my measurements** → 3D body model plus 8 measurements, each with an **80% range** and a confidence level.
  - Correct one value: "a tape-measured value always beats the camera, and photos never overwrite it."
  - Set **usual top size**: "FitIQ fuses whatever you know. In testing this is the single biggest lift."

> If live CV misbehaves, switch to **demo profile FIT-DEMO1** from the home page. It's the same flow, prebuilt.

### 2 · Product fit prediction (60 s): use **FIT-DEMO1**
- Shop → sorted by *best fit for me*. Every card shows your size and the fit probability.
- Open **Byford Slim Fit Oxford Shirt** (PF-MSH-001):
  - **Your size: M**. Every size is scored too small / good / too large, with **return risk** per size.
  - Click **XL**: a red return-risk warning appears. Click back to **M**.
  - **Region-by-region gauges**: chest room vs the comfort range for a slim cut and a regular-fit preference.
  - **Top model drivers** (SHAP): "the model is explainable by construction, and monotonic: more room can never make a size *more* likely to be too small."
  - The 3D avatar shows the **garment shell** for the selected size, coloured green / orange / blue per region.

### 3 · Agentic assistant (60 s)
Click **Ask FitIQ**, then click the suggestions in order and open the **agent trace** under each reply:
1. *"What size should I get?"*: Router → Fit Prediction Agent → Confidence Gate → Inventory Agent.
2. *"Can I get this in a store near me?"*: "M is sold out at your nearest store (Park Street) but in stock at Salt Lake." This is a deliberate demo gap.
3. Open **Stretch Slim Formal Shirt** (PF-MSH-003) and ask *"Is it available in store?"*: the size is out of stock everywhere, so the **Alternative Finder Agent** suggests similar items that fit and are in stock.
4. *"What is the fabric?"*: Product Intelligence Agent answers from the catalog search index and cites sources.
5. *"My chest is 40 inches"*: the Measurement Agent converts units and **asks for confirmation** before changing anything.

Line to say: *"The LLM never invents stock, sizes or probabilities. Every number comes from a model or tool. If Azure OpenAI is connected, it only rephrases, and a guard rejects any rewrite that adds a number."*

### 4 · Omnichannel with QR (45 s): open the **QR kit** page (top nav)
- **Customer phone:** scan a *Demo shelf tag* (e.g. Slim Fit Oxford Shirt) with the phone's normal camera app. The phone opens FitIQ, taps **Use demo profile**, and gets a big **YOUR SIZE M** plus nearby stock. The phone must be on the same Wi-Fi as the laptop.
- **Associate tablet:** go to **Store mode**, press **Scan QR**, and scan the **FIT-DEMO1 customer card**, then the shelf tag. The tablet shows "Bring size M" and stock *in this store*.
  - Over plain http, phone and tablet browsers usually block the live camera. Use **Upload QR image**, which opens the phone camera to take a photo of the code, or upload a PNG downloaded from the kit.
  - No second device? Click **Simulate scan** under any code. It does exactly what a scan does.
- **Consent:** Rohan (FIT-DEMO3) has Fit-ID look-up turned off. Typing `FIT-DEMO3` is refused, but scanning his profile QR or entering `Rohan` + `9000000003` works, because the customer being present and sharing it is the consent. Each access is logged with how it was granted. The **FIT-NOPE0** card shows "profile not found".

### 5 · Feedback loop (30 s)
- In store mode, record trial feedback **Too small**. Or in chat: *"The M was slightly tight around the chest."*
- The Feedback Agent runs a Bayesian update of the upper-body comfort offset. Show the before→after recommendation. On the Profile page, show **What FitIQ has learned about you**.
- "Store → online: the website recommendation has already changed."

### 6 · Model credibility (45 s): **Model insights** page
- Good-fit rate: **size chart 67% → FitIQ 73% (78% with photos + usual size); perfect-information ceiling 85%**. These are simulated outcomes calibrated to real-world fit rates.
- Body model: **~2–2.6 cm average error** on chest, waist and hip from front + side views (ANSUR II held-out), conformal 80% intervals, and a fairness table.
- **Real data**: on 192k RentTheRunway outcomes (temporal split), product fit history lifts macro-F1 from 0.37 to 0.48. "That's why we built the feedback loop."
- Zero monotonicity violations, calibration curve, and confusion matrix.
- Close on the **Limitations** box: "We don't claim Pantaloons accuracy or return reduction until a pilot."

### Likely judge questions
| Question | Answer |
|---|---|
| Is the fit data real? | Body data is real (ANSUR II, 6,068 people). Fit outcomes for our catalog are simulated, and we calibrated the simulator so size-chart shoppers get 67%, close to ModCloth's 69% and RentTheRunway's 74%. On 192k real RentTheRunway outcomes (time-ordered split), product fit history was the biggest lift. On ModCloth it didn't help, and we show that too. |
| How accurate are phone photos? | Validated on a held-out set with realistic clothing and camera noise: about 2.5 cm on circumferences. Real-photo accuracy needs a tape-measured pilot cohort, and FitIQ always shows ranges and lets the customer correct values. |
| Why not a deep 3D mesh model (SMPL)? | Licensing (SMPL is for non-commercial use) and validation. Our parametric avatar visualises the measurements; accuracy comes from the calibrated measurement model. Mesh models are a roadmap item once the licence is cleared. |
| What if the model is down? | It falls back to physics rules automatically (the `engine` field). Cold-start products use garment measurements only. |
| Privacy? | Photos stay in memory only. Consent is granular and revocable, every profile access is audit-logged, and profiles can be fully deleted. Body data is never used for marketing. |
