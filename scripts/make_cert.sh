#!/usr/bin/env bash
# Creates a self-signed HTTPS certificate for this laptop's LAN address so phones can use the
# camera (browsers only allow camera access on HTTPS). Re-run when your Wi-Fi IP changes.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p runtime/certs
IP="$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || hostname -I 2>/dev/null | awk '{print $1}')"
HOST="$(hostname -s 2>/dev/null || echo fitiq)"
SAN="DNS:localhost,DNS:${HOST}.local,IP:127.0.0.1"
[ -n "$IP" ] && SAN="${SAN},IP:${IP}"
openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 30 \
  -keyout runtime/certs/key.pem -out runtime/certs/cert.pem \
  -subj "/CN=FitIQ demo (${IP:-localhost})" -addext "subjectAltName=${SAN}" 2>/dev/null
echo "$IP" > runtime/certs/ip.txt
echo "HTTPS certificate created for ${SAN}"
