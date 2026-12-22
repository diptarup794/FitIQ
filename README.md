# FitIQ: agentic omnichannel fit intelligence

**FitIQ turns a few phone photos into a reusable Fit Profile, then tells a shopper which size of every garment will fit them, and why.** The same profile works online and in store. A multi-agent assistant explains the fit, checks store and online stock, finds alternatives, and learns from feedback. A 3D "Designer Showroom" shows the chosen size on a mannequin built from the shopper's own measurements.

Built as a Pantaloons prototype for the ABG Hackathon 2.0.

> **Prototype.** Catalog inventory and catalog fit outcomes are **sample or simulated** data, and the UI labels them that way. Body data and fit-outcome evidence come from real public datasets (see [Data](#data)). All demo people, phone numbers and accounts are fictitious.

<p align="center">
  <img src="docs/screenshots/01-home.png" alt="FitIQ landing page" width="100%">
</p>

---

## Contents
- [What it does](#what-it-does)
- [Screenshots](#screenshots)
- [Architecture](#architecture)
- [Models](#models)
- [Agents](#agents)
- [Data](#data)
- [Quick start](#quick-start)
- [Demo accounts](#demo-accounts)
- [Configuration](#configuration)
- [Repo layout](#repo-layout)
- [Privacy & security](#privacy--security)
- [Limitations](#limitations)
- [Documentation](#documentation)

---

## What it does

| For | FitIQ gives |
|---|---|
| **Shoppers (online)** | A 60-second Fit Profile from 1–2 phone photos, or from height/weight plus a size they already wear. Every product page then shows the best size, the chance it fits well, a confidence level, and a zone-by-zone fit map (chest, waist, shoulders, length) with cm of room. |
| **Shoppers (in store)** | A QR on their profile. A store associate scans it, or the shelf QR, and sees the right size and live stock for that store. |
| **Store associates** | Store mode: find a customer by QR, by name + mobile, or by Fit ID (only if the customer enabled it), then search or scan a product to get their size and the stock in this store and nearby. |
| **Admins** | A usage and performance dashboard, model governance and validation metrics (including fairness by subgroup), a printable shelf-QR kit, and the catalog. |
| **Everyone** | **Tapu**, a LangGraph agent that answers fit, stock and policy questions with tool calls and shows a trace of every step. |

**Designer Showroom.** A three.js scene puts the selected size on a mannequin graded to the shopper's body. Photo-real garments are painted onto the mannequin from the catalogue photo by one of three engines: an instant local overlay, a local virtual try-on model (FASHN VTON v1.5), or the Gemini image API. No customer photo is ever used for try-on.

---

## Screenshots

### Shopper
| Product page: size, confidence and fit map | Designer Showroom (3D try-on) |
|---|---|
| ![Product page](docs/screenshots/04-product.png) | ![Designer Showroom](docs/screenshots/06-showroom.png) |

| My Fit Profile: measurements with 80% ranges | Shop |
|---|---|
| ![Fit Profile](docs/screenshots/05-profile.png) | ![Shop](docs/screenshots/03-shop.png) |

<p align="center">
  <img src="docs/screenshots/11-mobile-product.png" alt="Product page on a phone" width="300"><br>
  <em>Mobile PWA: the product page on a phone</em>
</p>

### Store and admin
| Store mode | Admin dashboard |
|---|---|
| ![Store mode](docs/screenshots/07-store-mode.png) | ![Admin dashboard](docs/screenshots/09-admin.png) |

| Model insights & validation | Shelf QR kit |
|---|---|
| ![Model insights](docs/screenshots/08-insights.png) | ![QR kit](docs/screenshots/10-qr.png) |

| Sign-in with demo accounts |
|---|
| ![Sign in](docs/screenshots/02-login.png) |

A narrated walkthrough is in [docs/FitIQ_Demo_Video_Narrated.mp4](docs/FitIQ_Demo_Video_Narrated.mp4).

---

## Architecture

![FitIQ system architecture](docs/architecture.png)

- **One process, two ports.** `backend/serve.py` runs the FastAPI app on HTTP :8000 for the laptop and HTTPS :8443 for phones, sharing in-memory state.
- **Photo → Fit Profile.** MediaPipe pose and segmentation measure the silhouette. A CatBoost quantile model turns that into 8 tape measurements with 80% ranges, then fuses them with height/weight, usual brand sizes and corrections.
- **Fit engine.** Physics rules give cm of room per zone. The monotone fit model gives P(too small / good / too large) per size. Ranking picks the size and a confidence, and return risk flags risky choices.
- **Try-on.** Only the rendered mannequin and the catalogue photo are used, never a customer photo.
- **Offline by default.** Azure OpenAI and Gemini are optional add-ons.

---

## Models

All metrics are on held-out people. The in-app **Model insights** page shows them live.

| # | Model | Approach | Key result |
|---|---|---|---|
| 1 | **Photo → body measurements** | MediaPipe pose + segmentation → silhouette breadths/depths at landmark-anchored levels → CatBoost multi-quantile, trained on ANSUR II with simulated clothing and camera noise; split-conformal 80% intervals | Front + side MAE: chest 2.6 cm, waist 2.5, hip 2.0, shoulder 1.1; coverage ≈ 80%; naive ellipse baseline 3–12 cm |
| 2 | **Garment fit classifier** | Two CatBoost heads (too small / too large) with **monotonic physics constraints** on ease features plus isotonic calibration; ~40 engineered features (ease, relative ease, comfort window, stretch, brand, product feedback, personal offsets, measurement uncertainty) | Macro-F1 0.80 (oracle ceiling 0.875); ECE 0.007; 0 monotonicity violations |
| 3 | **Size ranking** | argmax P(good), alternate-size logic, confidence = P(good) × margin × measurement confidence | Good-fit rate: size chart 67% → FitIQ 73% (78% with photos + usual size); top-2 accuracy 85% |
| 4 | **Return risk** | CatBoost on (customer, product, chosen size) with monotonic constraints | Flags risky size choices on the product page |
| 5 | **Measurement calibration** | Learns clothing and cross-section bias; usual-size fusion (precision-weighted); user corrections treated as ground truth | Height/weight + usual size: good fit 63% → 77% |
| 6 | **Feedback learning** | Bayesian comfort-offset updates per customer and per product | Personal and product fit drift corrected after a few outcomes |
| — | **Real-outcome model** | CatBoost on RentTheRunway with a temporal split; history features only from earlier reviews | Product fit history lifts macro-F1 0.37 → 0.48, AUC 0.63 → 0.75 |

**Why a simulator?** No public dataset links body measurements, garment measurements *and* fit outcomes. The simulator uses real bodies, sees them through the photo model's real error, and adds hidden brand bias, per-unit production variation and personal comfort offsets. It is calibrated so size-chart shoppers get 67% good fit (real world: ModCloth 69%, RentTheRunway 74%). In a pilot, real purchase, return and feedback data would replace it.

Each component has its own write-up in [docs/models/](docs/models/README.md).

---

## Agents

The assistant (Tapu) is a LangGraph state graph ([backend/fitiq/agent/graph.py](backend/fitiq/agent/graph.py)):

```mermaid
flowchart LR
  U([Shopper message]) --> R[Router]
  R --> G{Profile gate}
  G --> BS[Body Scan]
  G --> M[Measurement<br/>asks before changing anything]
  G --> B[Browse]
  G --> PI[Product Intelligence<br/>TF-IDF over catalog, size charts,<br/>feedback and policies]
  G --> FB[Feedback & Profile<br/>Bayesian comfort offsets]
  G --> F[Fit Prediction]
  G --> RS
  F --> C{Confidence gate}
  C --> PI
  C --> A[Alternative Finder]
  C --> I[Inventory & Fulfilment]
  I --> A
  I --> RS
  BS & M & B & PI & FB & A --> RS[Responder]
  RS --> E([Reply + agent trace])
```

The Responder builds a grounded answer from templates. If an LLM is configured, it only rephrases that answer. The input is PII-masked and filtered for prompt injection, and a numeric guard rejects any rewrite that adds numbers. Without an LLM, FitIQ works fully offline.

---

## Data

| Dataset | Size | Used for | Licence note |
|---|---|---|---|
| ANSUR II (US Army 2012) | 6,068 people, 93 tape measurements | Body-measurement model; simulated shoppers; size grading | Public domain |
| RentTheRunway (UCSD, Misra et al. 2018) | 192,544 fit outcomes | Real-world evidence for product and customer history | Research use; review before commercial use |
| ModCloth (UCSD, Misra et al. 2018) | 82,790 fit outcomes | Real-world evidence | Research use; usernames and review text dropped, IDs hashed |
| Pantaloons AW-26 catalogue specs | Garment measurements per size, brand size charts | Garment sizes, house size charts, design ease, brand cuts | Processed output in `data/processed/` |
| Demo catalog & inventory | 36 SKUs, 9 categories, 4 stores | Shop, store mode, stock checks | Sample / simulated |
| MediaPipe Pose (heavy) + Selfie multiclass segmenter | — | CV front-end | Apache 2.0 |
| FASHN VTON v1.5 (optional) | — | Local photo-real try-on | Apache 2.0 |

The raw AW-26 Excel sheet is not in the repo (`data/raw/` is git-ignored). The processed JSON it produces is included, so the app runs without it.

---

## Quick start

**Requirements:** macOS or Linux, Python 3.11, Node 18+, ~4 GB free disk.

```bash
git clone https://github.com/diptarup794/FitIQ.git
cd FitIQ

./run.sh --setup   # first time: venv, public-data download, train all models (~12 min), build UI, demo data
./run.sh           # then open http://localhost:8000
```

On phones on the same Wi-Fi, open `https://<laptop-ip>:8443` and accept the one-time certificate warning. The camera needs HTTPS. `run.sh` creates and refreshes a local certificate for you.

Run the end-to-end checks (API + agents):

```bash
.venv/bin/python scripts/06_smoke_test.py
```

**Frontend development** (hot reload against the running API):

```bash
cd frontend && npm install && npm run dev
```

**Optional: local photo-real try-on** (Apple-silicon Mac, ~20 s per image). Create `.venv-tryon` with FASHN VTON v1.5, then pre-render looks so every product shows instantly:

```bash
node scripts/08_precompute_looks.mjs http://localhost:8000 rec   # sizes the demo shoppers see
node scripts/08_precompute_looks.mjs http://localhost:8000 all   # every size
```

---

## Demo accounts

Fictitious people and numbers. The sign-in page lists them all; click a row to sign in.

| Role | Sign in with | Sees |
|---|---|---|
| **Customer** | name + mobile: `Aarav` / `9000000001`, `Meera` / `9000000002`, `Rohan` / `9000000003` (Fit-ID look-up off), `Priya` / `9000000004` (no photos) | Shop, My Fit Profile, Designer Showroom, assistant |
| **Store staff** | Employee ID + PIN: `EMP1001`, `EMP1002` (Kolkata), `EMP2001`, `EMP2002` (Mumbai); PIN `1234` | Store mode for their store |
| **Admin** | `ADMIN01` / `admin@123` | Dashboard, model insights, QR kit, catalog, store mode |

AI-generated demo shoppers with front/side/back photos for trying the photo scan are in [demo/users/](demo/users/README.md).

> These credentials are for local demos only. Change them before exposing the app on any network you don't control.

---

## Configuration

All optional. Without any of these, FitIQ runs fully offline.

| Variable | Effect |
|---|---|
| `AZURE_OPENAI_ENDPOINT`, `AZURE_OPENAI_API_KEY`, `AZURE_OPENAI_DEPLOYMENT` | Lets an LLM rephrase the assistant's grounded answers (numbers are guarded) |
| `GEMINI_API_KEY` (or file `runtime/gemini_key`) | Paints photo-real looks with the Gemini image API, from 4 sides, in ~10–20 s |
| `FITIQ_HTTP_PORT`, `FITIQ_HTTPS_PORT` | Ports (defaults 8000 / 8443) |

Runtime state (SQLite DB, caches, certificates, secrets) lives in `runtime/`, which is git-ignored.

---

## Repo layout

```
backend/
  serve.py              one process serving HTTP :8000 and HTTPS :8443
  fitiq/
    api.py              FastAPI routes (role-checked)
    services.py         recommendation, fusion and profile logic
    auth.py · store.py  sessions, hashed secrets, SQLite store, audit log
    catalog.py · aw26.py · brand_sizes.py · fit_rules.py
    tryon.py · overlay_tryon.py · gemini_tryon.py · garment_vision.py
    models/             body · features · simulator · fit_model · ranking · return_risk
    cv/                 photo pipeline: quality gate, silhouette measurement, multi-view consistency
    agent/              graph.py (LangGraph) · knowledge.py (retrieval) · llm.py (optional)
frontend/               React + Vite + three.js PWA
  src/pages/            Home · Shop · Product · Profile · Showroom · StoreMode · Admin · Insights · QrSheet · Scan · Studio
  src/components/       bodyMesh, showroom stage/post-processing, fit map, assistant, scanner
scripts/                01 prepare data · 02 body model · 03 fit/rank/return models · 04 real-world model
                        06 smoke test · 07–10 demo users · 08 precompute looks · tryon_worker.py
models/                 trained models + MediaPipe CV models
data/processed/         prepared datasets, catalog, inventory, fit calibration
reports/                JSON metrics from training (shown in the app)
demo/                   AI-generated demo users and synthetic renders
docs/                   model docs, whitepaper, decks, demo scripts, demo videos, screenshots
```

---

## Privacy & security

- Body photos are processed in memory and never written to disk. The UI receives only a silhouette.
- Consent is explicit and granular: processing, store access and training use are separate choices.
- Phone numbers are stored only as a salted hash plus a masked form. Staff and admin secrets are PBKDF2-hashed. Sessions are random bearer tokens (12 h).
- Every API enforces the caller's role on the server. Every profile access and change is audit-logged.
- Customers can correct or delete their data. Body data is never used for marketing.
- Try-on uses only the rendered mannequin and catalogue photos, never a customer photo.
- Production would add an OTP to customer sign-in.

---

## Limitations

- Sample catalog and simulated inventory; simulated catalog fit outcomes.
- The body model is trained on US Army data (ANSUR II). It needs an Indian pilot with tape-measured ground truth across skin tones and lighting.
- The 3D avatar visualises measurements; it is not evidence of accuracy.
- Research datasets and model licences need review before any commercial use.

---

## Documentation

| Doc | What's in it |
|---|---|
| [docs/models/](docs/models/README.md) | One page per model: inputs, training, metrics, failure modes |
| [docs/FitIQ_Technical_Whitepaper.docx](docs/FitIQ_Technical_Whitepaper.docx) | Full technical write-up |
| [docs/FitIQ_3D_Modelling.docx](docs/FitIQ_3D_Modelling.docx) | Mannequin grading and garment rendering |
| [docs/FitIQ_Business_Scope.docx](docs/FitIQ_Business_Scope.docx) | Business case and scope |
| [docs/FitIQ_How_It_Works.html](docs/FitIQ_How_It_Works.html) | Visual explainer |
| [DEMO_SCRIPT.md](DEMO_SCRIPT.md) · [docs/FitIQ_Demo_Script_4min.md](docs/FitIQ_Demo_Script_4min.md) | Presenter scripts |
| [docs/FitIQ_Leadership_Review.pptx](docs/FitIQ_Leadership_Review.pptx) · [docs/FitIQ_ABG_Hackathon_2.0_final_no_animation.pptx](docs/FitIQ_ABG_Hackathon_2.0_final_no_animation.pptx) | Decks |

---

## License

Code is released under the [MIT License](LICENSE). Third-party datasets and models (ANSUR II, RentTheRunway, ModCloth, MediaPipe, FASHN VTON) keep their own licences; see [Data](#data).
