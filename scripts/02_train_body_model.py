"""Step 2 - train + evaluate the body-measurement (CV calibration) model on ANSUR II."""
import json
import sys
import time
from pathlib import Path

import pandas as pd
from sklearn.model_selection import train_test_split

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
from fitiq.config import DATA_PROCESSED, REPORTS_DIR, SEED  # noqa: E402
from fitiq.models.body import BodyMeasurementModel, evaluate  # noqa: E402

ansur = pd.read_pickle(DATA_PROCESSED / "ansur.pkl")
train, test = train_test_split(ansur, test_size=0.2, random_state=SEED, stratify=ansur.gender)
t0 = time.time()
model = BodyMeasurementModel().fit(train.reset_index(drop=True))
print(f"trained in {time.time() - t0:.0f}s")
rep = evaluate(model, test.reset_index(drop=True))
model.save()
(REPORTS_DIR / "body_model_metrics.json").write_text(json.dumps(rep, indent=2))
for v, r in rep["variants"].items():
    print(v, {t: (m["mae_cm"], m["coverage_80"]) for t, m in r.items()})
print("ellipse baseline MAE:", rep["baseline_ellipse"])
print("fairness:", json.dumps(rep["fairness"], indent=1))
