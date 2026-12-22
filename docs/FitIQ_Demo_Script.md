# FitIQ – 5-minute live demo script

All shoppers, phone numbers and staff below are fictitious demo data.

## Before you start (10 minutes ahead)

1. Start the app (`backend/serve.py`) and open http://localhost:8000 in Chrome, full screen, zoom 100%.
2. Reset the demo data: **Admin → Dashboard → Reset demo data** (or `POST /api/demo/reset`).
3. Warm the cache: sign in as the customer, open **Shirts → Peregrine Regular Fit Shirt**, wait for the **On you** look to load, then click through sizes S, M and L once.
4. Open three tabs so you never type a password live:
   - **Tab 1, customer:** Aarav Sen / 9000000001 (Fit ID FIT-DEMO1), on the Shop page.
   - **Tab 2, staff:** EMP1002 / PIN 1234 (Pantaloons Park Street), on Store mode.
   - **Tab 3, admin:** ADMIN01 / admin@123, on Model insights.
5. Close Slack, mail and other heavy apps; the on-device try-on model needs the memory.

## The script

| Time | Screen | What you click | What you say |
|---|---|---|---|
| **0:00–0:30** | Home page | Nothing; let the mannequin animate | "Nearly one in four apparel orders comes back, and the top reason is size. Shoppers guess, because an M in one brand is an L in another. FitIQ gives every Pantaloons shopper one fit profile that knows their body and how each of our brands cuts, online and in store." |
| **0:30–1:10** | Create Fit Profile | Click **Create Fit Profile** and show step 1. Point at consent, **Add a brand** and the fit preference. Don't submit; switch to Tab 1. | "Onboarding takes under a minute: height, an optional brand and size they already wear, and two phone photos. Photos are analysed in memory and deleted; only measurements are kept, with masked contact details and explicit consent. From that we build a personal 3D mannequin, calibrated on Pantaloons body measurement data." |
| **1:10–1:30** | Shop (Tab 1) | Scroll the grid slowly | "Every product now shows *your* size and how likely it is to fit, and the catalogue is sorted by best fit for you. No size chart needed." |
| **1:30–2:30** | Product page: Regular Fit Shirt | Open it. Point at **M · 80% likely to fit well**. Click **Fit map**, then back to **Garment**, and drag to rotate. Click **L** (51%) and back to **M**. Scroll to **Every size, scored for you** and **Why M?** | "Size M, 80% likely to fit, high confidence. This isn't a lookup table. Several models vote: body measurements against the garment's real dimensions, how this brand runs, fabric stretch and your fit preference. The fit map shows room zone by zone: chest has 18 cm against a comfortable 11 to 24. Switch to L and the odds drop to 51%. And it explains itself: *why not S, why not L*, and the drivers behind the call." |
| **2:30–3:20** | Ask FitIQ | Click **Ask FitIQ** and type: *Which size should I get, and is it in a store near me?* Then type: *What about L?* | "This is the agent. One question, and it routes to the fit model, then inventory: M is sold out at Park Street, 2 left at Salt Lake, 5.7 km away, plus 6 online. Under 100 ms. Follow-ups keep context: L comes out at 51%. Every number comes from the models; the language model may only rephrase, and it can't invent figures." |
| **3:20–3:45** | Designer Showroom | On the product page, click **Try it on in the Designer Showroom**. Click **Side**, then **Back**. | "For engagement, the Designer Showroom puts the look on your mannequin in a virtual store, with the original AW-26 photo and the in-store QR beside it." (Keep it short; this is the wow moment, not the accuracy story.) |
| **3:45–4:25** | Store mode (Tab 2) | Look up **FIT-DEMO1** (or the name + mobile). Show the shopper's sizes and a shelf QR. | "In store, an associate looks the shopper up by Fit ID, name and phone, or by scanning their QR, and sees their sizes and stock across nearby stores. Every shelf has a QR; scanning it shows the shopper their size for that product. Same profile, online and offline." |
| **4:25–4:50** | Model insights (Tab 3) | Scroll the accuracy charts | "Leadership view. Against size-chart-only guessing, fit accuracy goes from 69% to 76%, the 'too small' error rate drops from 22.7% to 18.6%, and confident recommendations rise from 66% to 80%. It learns from every return and every 'it fit' tap." |
| **4:50–5:00** | Back to Tab 1, product page | — | "Fewer returns, more conversion, one fit profile across channels. We're asking for a 3-month pilot in Kolkata stores." |

## If something goes wrong

- **"On you" still says "Preparing the real look":** stay on **Fit map**; it tells the same story. Say: "The photo-real look renders on-device; on a GPU server this is instant."
- **The assistant is slow or down:** the product page already shows size, odds and stock. Point at **Availability · size M** and the **Why M?** panel.
- **The showroom stutters:** skip it; it's optional for time.
- **Data looks odd after rehearsals:** click **Reset demo data** on the admin dashboard.

## Likely questions

- **How accurate is it?** 76% exact-size accuracy against 69% for size charts, tested on held-out shoppers. It improves with feedback.
- **What about privacy?** Photos are never stored, only measurements. Phone numbers are masked. Consent is explicit, and a shopper can delete their profile any time.
- **Does it need special hardware?** No: phone photos for shoppers, and a normal browser in store. A GPU server gives instant photo-real try-on. NVIDIA NeDO cloth physics was trialled and is a GPU-phase item for seamless draping.
- **Is the inventory real?** In the demo it's simulated. The pilot plugs into the live stock feed.
- **Other brands?** Brand calibration learns how each brand cuts from shoppers' "I wear M in X" entries.
