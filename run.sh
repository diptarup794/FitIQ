#!/usr/bin/env bash
# One-command launcher for the FitIQ demo (macOS / Linux).
#   ./run.sh            -> serve API + built UI on http://localhost:8000
#   ./run.sh --setup    -> create venv, install deps, prepare data, train all models, build UI, build demo
set -euo pipefail
cd "$(dirname "$0")"

if [[ "${1:-}" == "--setup" ]]; then
  python3 -m venv .venv
  .venv/bin/pip install -q --upgrade pip
  .venv/bin/pip install -q -r requirements.txt
  mkdir -p data/raw models/cv
  [[ -f data/raw/rtr.json.gz ]] || curl -sL -o data/raw/rtr.json.gz https://mcauleylab.ucsd.edu/public_datasets/data/renttherunway/renttherunway_final_data.json.gz
  [[ -f data/raw/modcloth.json.gz ]] || curl -sL -o data/raw/modcloth.json.gz https://mcauleylab.ucsd.edu/public_datasets/data/modcloth/modcloth_final_data.json.gz
  [[ -f data/raw/ansur_male.csv ]] || curl -sL -o data/raw/ansur_male.csv https://tools.openlab.psu.edu/publicData/ANSUR_II_MALE_Public.csv
  [[ -f data/raw/ansur_female.csv ]] || curl -sL -o data/raw/ansur_female.csv https://tools.openlab.psu.edu/publicData/ANSUR_II_FEMALE_Public.csv
  [[ -f models/cv/pose_landmarker_heavy.task ]] || curl -sL -o models/cv/pose_landmarker_heavy.task https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_heavy/float16/latest/pose_landmarker_heavy.task
  [[ -f models/cv/selfie_multiclass.tflite ]] || curl -sL -o models/cv/selfie_multiclass.tflite https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_multiclass_256x256/float32/latest/selfie_multiclass_256x256.tflite
  .venv/bin/python scripts/01_prepare_data.py
  .venv/bin/python scripts/02_train_body_model.py
  (cd backend && ../.venv/bin/python -m fitiq.aw26)            # Pantaloons AW-26 garments + size charts
  .venv/bin/python scripts/03_train_fit_models.py
  .venv/bin/python scripts/04_train_realworld.py
  (cd frontend && npm install --no-audit --no-fund && npm run build)
  (cd backend && ../.venv/bin/python -m fitiq.demo)
  (cd backend && ../.venv/bin/python -m fitiq.garment_vision)  # AW-26 photos -> fabric tiles + fit-map lines
fi

# HTTPS certificate for phones (camera needs HTTPS); refresh it if the Wi-Fi IP changed
CUR_IP="$(ipconfig getifaddr en0 2>/dev/null || hostname -I 2>/dev/null | awk '{print $1}')"
if [[ ! -f runtime/certs/cert.pem || "$(cat runtime/certs/ip.txt 2>/dev/null)" != "$CUR_IP" ]]; then ./scripts/make_cert.sh; fi

cd backend
echo "FitIQ on this laptop : http://localhost:8000"
echo "FitIQ on phones      : https://${CUR_IP}:8443   (same Wi-Fi; accept the one-time certificate warning)"
exec ../.venv/bin/python serve.py
