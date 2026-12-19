"""Loopback-only browser demos backed by local Titanoboa contract instances."""

import argparse
import json
import re
from collections import deque
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Lock
from uuid import uuid4

import boa
from boa.contracts.base_evm_contract import BoaError

from board import ERRORS as BOARD_ERRORS
from board import Board, parse as parse_board


ROOT = Path(__file__).resolve().parent
HOST = "127.0.0.1"
ROLES = ("A", "B")
ACTIONS = ("claim", "complete")
SESSION_ID = re.compile(r"[0-9a-f]{32}")
BOARD_PATHS = ("/api/board/action", "/api/board/restart")
# Board requests also carry a title or a delivery note.
BOARD_BODY_MAX = 1024
REVERT_REASONS = ("not open", "self claim", "only requester", "not claimed")
STATIC = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/index.html": ("index.html", "text/html; charset=utf-8"),
    "/design.html": ("design.html", "text/html; charset=utf-8"),
    "/styles.css": ("styles.css", "text/css; charset=utf-8"),
    "/design.css": ("design.css", "text/css; charset=utf-8"),
    "/app.js": ("app.js", "text/javascript; charset=utf-8"),
    "/board.html": ("board.html", "text/html; charset=utf-8"),
    "/board.css": ("board.css", "text/css; charset=utf-8"),
    "/board.js": ("board.js", "text/javascript; charset=utf-8"),
    "/assets/mutual-aid.webp": ("assets/mutual-aid.webp", "image/webp"),
}


class Demo:
    def __init__(self):
        self.env = boa.env
        self.accounts = {role: self.env.generate_address() for role in ROLES}
        # Serialize reads, writes and restarts so tabs observe one complete session.
        self.lock = Lock()
        self.history = deque(maxlen=12)
        self._start_session()

    def _start_session(self):
        session = uuid4().hex
        with self.env.prank(self.accounts["A"]):
            contract = boa.load(str(ROOT / "contracts" / "TinyFavors.vy"))
        # Switch the active instance only after deployment succeeds.
        self.contract = contract
        self.session = session
        self.history.clear()

    def _snapshot(self):
        return {
            "session": self.session,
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

    def _session_changed(self):
        return {"error": "session changed", "state": self._snapshot()}

    def restart(self, session):
        with self.lock:
            if session != self.session:
                return self._session_changed()
            self._start_session()
            return {"state": self._snapshot()}

    def execute(self, role, action, session=None):
        with self.lock:
            if session is not None and session != self.session:
                return self._session_changed()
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
        # The board has its own environment, so its clock never moves the single-task demo.
        self.board = Board()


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
        elif self.path == "/api/board":
            self._json(200, self.server.board.read())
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
        if self.path not in ("/api/action", "/api/restart") + BOARD_PATHS:
            self._json(404, {"error": "not found"})
            return
        if self.headers.get_content_type() != "application/json":
            self._json(415, {"error": "expected application/json"})
            return
        try:
            size = int(self.headers.get("Content-Length", "0"))
            limit = BOARD_BODY_MAX if self.path in BOARD_PATHS else 256
            if not 0 < size <= limit:
                raise ValueError("invalid body length")
            payload = json.loads(self.rfile.read(size))
            if not isinstance(payload, dict):
                raise ValueError("invalid fields")
            session = payload.get("session")
            if "session" in payload and (not isinstance(session, str) or not SESSION_ID.fullmatch(session)):
                raise ValueError("invalid session")
            restart = self.path == "/api/restart"
            if self.path in BOARD_PATHS:
                parse_board(self.path, payload)
            elif restart:
                if payload.keys() != {"session"}:
                    raise ValueError("expected session")
            else:
                if payload.keys() not in ({"role", "action"}, {"role", "action", "session"}):
                    raise ValueError("invalid fields")
                if payload["role"] not in ROLES or payload["action"] not in ACTIONS:
                    raise ValueError("unknown role or action")
        except (ValueError, TimeoutError) as error:
            if self.path in BOARD_PATHS:
                reason = str(error)
                detail = reason if reason in BOARD_ERRORS else "invalid board request"
                self._json(400, {"error": detail})
                return
            error = "invalid restart request" if self.path == "/api/restart" else "invalid action request"
            self._json(400, {"error": error})
            return

        try:
            demo = self.server.demo
            if self.path in BOARD_PATHS:
                response = self.server.board.handle(self.path, payload)
            elif restart:
                response = demo.restart(session)
            else:
                response = demo.execute(payload["role"], payload["action"], session)
        except Exception as error:
            self.log_error("Simulation error: %s", error)
            self._json(500, {"error": "simulation error"})
            return
        conflict = response.get("error") or response.get("result", {}).get("reason")
        self._json(409 if conflict else 200, response)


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
