"""Loopback-only browser demo backed by one Titanoboa contract instance."""

import argparse
import json
from collections import deque
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Lock

import boa
from boa.contracts.base_evm_contract import BoaError


ROOT = Path(__file__).resolve().parent
HOST = "127.0.0.1"
ROLES = ("A", "B")
ACTIONS = ("claim", "complete")
REVERT_REASONS = ("not open", "self claim", "only requester", "not claimed")
STATIC = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/index.html": ("index.html", "text/html; charset=utf-8"),
    "/design.html": ("design.html", "text/html; charset=utf-8"),
    "/styles.css": ("styles.css", "text/css; charset=utf-8"),
    "/design.css": ("design.css", "text/css; charset=utf-8"),
    "/app.js": ("app.js", "text/javascript; charset=utf-8"),
    "/assets/mutual-aid.webp": ("assets/mutual-aid.webp", "image/webp"),
}


class Demo:
    def __init__(self):
        self.env = boa.env
        self.accounts = {role: self.env.generate_address() for role in ROLES}
        with self.env.prank(self.accounts["A"]):
            self.contract = boa.load(str(ROOT / "contracts" / "TinyFavors.vy"))
        # Serialize state reads, calls and history so browser tabs observe whole operations.
        self.lock = Lock()
        self.history = deque(maxlen=12)

    def _snapshot(self):
        return {
            "contract": str(self.contract.address),
            "accounts": {role: str(address) for role, address in self.accounts.items()},
            "status": self.contract.status(),
            "claimant": str(self.contract.claimant()),
            "escrow": self.contract.escrow(),
            "balances": {role: self.contract.balance_of(address)
                         for role, address in self.accounts.items()},
            "history": list(self.history),
        }

    def read(self):
        with self.lock:
            return self._snapshot()

    def execute(self, role, action):
        with self.lock:
            operation = {"claim": self.contract.claim, "complete": self.contract.complete}[action]
            reason = None
            try:
                with self.env.prank(self.accounts[role]):
                    operation()
            except BoaError as error:
                # Read the EVM revert reason. Infrastructure errors still surface as 500s.
                reason = getattr(error.stack_trace.last_frame, "pretty_vm_reason", None)
                if reason not in REVERT_REASONS:
                    raise

            entry = {"role": role, "action": action, "reason": reason,
                     "time": datetime.now().astimezone().isoformat(timespec="seconds")}
            self.history.appendleft(entry)
            return {"result": entry, "state": self._snapshot()}


class DemoServer(ThreadingHTTPServer):
    def __init__(self, port):
        super().__init__((HOST, port), DemoHandler)
        self.authority = f"{HOST}:{self.server_port}"
        self.demo = Demo()


class DemoHandler(BaseHTTPRequestHandler):
    # Each HTTP request is brief. This also bounds incomplete request bodies.
    timeout = 5

    def _send(self, status, content_type, body):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'")
        self.end_headers()
        self.wfile.write(body)

    def _json(self, status, data):
        self._send(status, "application/json; charset=utf-8", json.dumps(data).encode("utf-8"))

    def _valid_host(self):
        return self.headers.get("Host") == self.server.authority

    def do_GET(self):
        if not self._valid_host():
            self._json(403, {"error": "invalid host"})
        elif self.path == "/api/state":
            self._json(200, self.server.demo.read())
        elif self.path in STATIC:
            filename, content_type = STATIC[self.path]
            file = ROOT / "web" / filename
            if file.is_file():
                self._send(200, content_type, file.read_bytes())
            else:
                self._json(404, {"error": "not found"})
        else:
            self._json(404, {"error": "not found"})

    def do_POST(self):
        origin = self.headers.get("Origin")
        if not self._valid_host() or origin not in (None, f"http://{self.server.authority}"):
            self._json(403, {"error": "invalid origin"})
            return
        if self.path != "/api/action":
            self._json(404, {"error": "not found"})
            return
        if self.headers.get_content_type() != "application/json":
            self._json(415, {"error": "expected application/json"})
            return
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= 256:
                raise ValueError("invalid body length")
            payload = json.loads(self.rfile.read(size))
            if not isinstance(payload, dict) or payload.keys() != {"role", "action"}:
                raise ValueError("invalid fields")
            role, action = payload["role"], payload["action"]
            if role not in ROLES or action not in ACTIONS:
                raise ValueError("unknown role or action")
        except (ValueError, TimeoutError):
            self._json(400, {"error": "invalid action request"})
            return

        try:
            response = self.server.demo.execute(role, action)
        except Exception as error:
            self.log_error("Simulation error: %s", error)
            self._json(500, {"error": "simulation error"})
            return
        self._json(409 if response["result"]["reason"] else 200, response)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8000)
    args = parser.parse_args()
    with DemoServer(args.port) as server:
        print(f"Curious Commons · http://{server.authority}/", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
