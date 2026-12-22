#!/bin/bash
# Point FitIQ's photo-real try-on at a GPU server (the Colab notebook scripts/colab/FitIQ_tryon_gpu.ipynb prints both).
#   scripts/tryon_remote.sh <link> <password>     use the GPU server (takes effect on the next job, no restart)
#   scripts/tryon_remote.sh off                   back to this laptop
set -e
cd "$(dirname "$0")/.."
F=runtime/tryon_remote.json
if [ "$1" = "off" ]; then rm -f "$F"; echo "Try-on runs on this laptop again (restart the server to preload the local model)."; exit 0; fi
if [ -z "$2" ]; then echo "usage: $0 <link> <password> | off"; exit 1; fi
URL="${1%/}"
case "$URL" in https://*) ;; *) echo "the link must start with https://"; exit 1;; esac
echo "Checking $URL ..."
curl -sf --max-time 20 "$URL/health" || { echo; echo "Can't reach the GPU server - is the Colab notebook still running?"; exit 1; }
echo
umask 077
printf '{"url": "%s", "token": "%s"}\n' "$URL" "$2" > "$F"
echo "FitIQ now sends try-on jobs to the GPU server."
