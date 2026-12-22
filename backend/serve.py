"""Run FitIQ on HTTP :8000 (laptop) and HTTPS :8443 (phones - camera needs HTTPS) in ONE process,
so both share the same in-memory state (inventory, sessions, telemetry)."""
import asyncio
import os
from pathlib import Path

import uvicorn

ROOT = Path(__file__).resolve().parents[1]
CERT, KEY = ROOT / "runtime/certs/cert.pem", ROOT / "runtime/certs/key.pem"
HTTP_PORT = int(os.getenv("FITIQ_HTTP_PORT", "8000"))
HTTPS_PORT = int(os.getenv("FITIQ_HTTPS_PORT", "8443"))


async def main():
    from fitiq.api import app  # import once -> one shared app instance
    servers = [uvicorn.Server(uvicorn.Config(app, host="0.0.0.0", port=HTTP_PORT, log_level="warning"))]
    if CERT.exists() and KEY.exists():
        servers.append(uvicorn.Server(uvicorn.Config(app, host="0.0.0.0", port=HTTPS_PORT, log_level="warning",
                                                     ssl_certfile=str(CERT), ssl_keyfile=str(KEY))))
        print(f"FitIQ: http://localhost:{HTTP_PORT}  |  phones: https://<laptop-ip>:{HTTPS_PORT}", flush=True)
    else:
        print(f"FitIQ: http://localhost:{HTTP_PORT}  (no certificate - run scripts/make_cert.sh for phone camera)", flush=True)
    await asyncio.gather(*(s.serve() for s in servers))


if __name__ == "__main__":
    asyncio.run(main())
