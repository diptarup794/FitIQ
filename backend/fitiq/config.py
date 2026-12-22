"""Central paths and constants for FitIQ."""
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DATA_RAW = ROOT / "data" / "raw"
DATA_PROCESSED = ROOT / "data" / "processed"
MODELS_DIR = ROOT / "models"
CV_MODELS_DIR = MODELS_DIR / "cv"
REPORTS_DIR = ROOT / "reports"
RUNTIME_DIR = ROOT / "runtime"          # sqlite db, temp uploads (git-ignored)
FRONTEND_DIST = ROOT / "frontend" / "dist"

for _p in (DATA_PROCESSED, MODELS_DIR, REPORTS_DIR, RUNTIME_DIR):
    _p.mkdir(parents=True, exist_ok=True)

DB_PATH = RUNTIME_DIR / "fitiq.sqlite3"

# Body measurements FitIQ tracks (all in cm).
MEASUREMENTS = [
    "chest", "waist", "hip", "shoulder", "sleeve", "inseam", "neck", "thigh",
]
MEASUREMENT_LABELS = {
    "chest": "Chest", "waist": "Waist", "hip": "Hip / Seat", "shoulder": "Shoulder width",
    "sleeve": "Sleeve length", "inseam": "Inseam", "neck": "Neck", "thigh": "Thigh",
}

FIT_CLASSES = ["too_small", "good", "too_large"]
FIT_PREFERENCES = ["slim", "regular", "relaxed", "oversized"]

SEED = 42
