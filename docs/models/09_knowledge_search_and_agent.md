# 9. Knowledge search & Tapu agent

**Code:** `backend/fitiq/agent/knowledge.py`, `backend/fitiq/agent/graph.py`, `backend/fitiq/agent/llm.py` · **Type:** TF-IDF retrieval + rule-based LangGraph agent. No LLM is active.

## What it does
Tapu, the showroom stylist, and "Ask FitIQ" answer shopper questions by **calling the other models as tools**. The agent never invents sizes, probabilities, measurements or stock; those always come from Models 1–6 and the inventory service.

## Components
### A. Knowledge search (Product Intelligence)
- **Corpus:**
  - every catalogue product (name, brand, fabric, care, stretch, fit type, colour, description);
  - 5 policy documents: returns, privacy, photo capture, accuracy, alterations.
- **Model:** a TF-IDF vectoriser (unigrams + bigrams, sublinear term frequency, English stop words) with cosine similarity. It boosts the current product's documents.
- **Used for:** fabric, care, price and colour questions, privacy, how to take photos, how accurate FitIQ is, alterations.

### B. Agent (LangGraph)
- **Router:** a regex intent classifier with entity extraction (size, city, body zones, measurements in cm or inches, showroom commands). It understands English and common Hinglish ("kaunsa size", "tight hai", "store mein").
- **Intents:**
  - `find_size, explain_fit, stock_check, alternatives, reserve`;
  - `feedback, measurement_update, product_question, showroom_control`;
  - `scan_help, help, out_of_scope`.
- **Agents (graph nodes):**
  - Body Scan;
  - Measurement (proposes corrections and waits for confirmation);
  - Browse;
  - Fit Prediction (Models 2–3);
  - Confidence Gate;
  - Inventory;
  - Alternatives;
  - Product Intelligence (A);
  - Feedback (Model 6);
  - Responder.
- **Multi-intent:** splits "which size **and** is it in a store near me?" into up to 2 clauses.
- **Memory:** short-term, per conversation (product, size, city, last intent; 1-hour TTL), scoped to the signed-in user. It resolves "what about L?", "and in Mumbai?", "next size up".
- **Actions:** returns showroom actions (`set_size, show_fitmap, camera, open_wardrobe, offer_swap`) that the 3D showroom executes.
- **Human-in-the-loop:** reservations and measurement changes are proposed as confirm cards. Nothing changes without the user's OK.
- **Guardrails:**
  - off-topic refusal;
  - PII (email and phone) masking and prompt-injection stripping before any LLM call;
  - an optional LLM rewording step (Azure OpenAI) that rejects any rewrite introducing a new number. It is currently off.

## Data
The catalogue, policy texts and the outputs of the other models. No conversational training data is used.

## Tuning
The regex patterns and routing rules were tuned on scripted test conversations covering every intent, follow-ups, compound questions and Hinglish.

## Performance
- Functional tests: the agent scenarios in `scripts/06_smoke_test.py` plus a showroom browser test, covering:
  - size + stock compound questions;
  - follow-ups;
  - camera, fit-map and wardrobe actions;
  - a reserve confirm card;
  - Hinglish;
  - an off-topic refusal.
- Responses are deterministic and grounded; typical latency is tens of milliseconds, with no LLM.
- **Not yet measured:** intent accuracy on real shopper messages. That needs a labelled set of real queries.

## Next steps
- An optional LLM planner (Azure OpenAI is already wired) for free-form language, with the rules kept as fallback.
- A labelled evaluation set of real queries.
- WhatsApp channel (Phase 2).
