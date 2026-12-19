"""Verify HTTP validation and competing settlements on a fresh local instance."""

import json
import unittest
from concurrent.futures import ThreadPoolExecutor
from threading import Thread
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from serve import DemoServer


class WebTest(unittest.TestCase):
    def test_two_requests_can_only_settle_once(self):
        with DemoServer(0) as server:
            worker = Thread(target=server.serve_forever, daemon=True)
            worker.start()
            try:
                self.check_workflow(f"http://{server.authority}")
            finally:
                server.shutdown()
                worker.join()

    def check_workflow(self, origin):
        def request(path, payload=None, headers=None):
            data = json.dumps(payload).encode("utf-8") if payload is not None else None
            req = Request(origin + path, data=data, headers=headers or {})
            try:
                response = urlopen(req, timeout=5)
            except HTTPError as error:
                response = error
            with response:
                return response.status, json.load(response)

        def action(role, method, **headers):
            return request("/api/action", {"role": role, "action": method},
                           {"Content-Type": "application/json", **headers})

        status, initial = request("/api/state")
        self.assertEqual(status, 200)
        self.assertEqual((initial["status"], initial["escrow"], initial["balances"]),
                         (0, 5, {"A": 0, "B": 0}))
        self.assertEqual(action("C", "claim")[0], 400)
        self.assertEqual(action("B", "claim", Origin="https://example.com")[0], 403)
        self.assertEqual(request("/serve.py")[0], 404)
        self.assertEqual(request("/api/state")[1], initial)

        status, claimed = action("B", "claim")
        self.assertEqual(status, 200)
        self.assertEqual(claimed["state"]["claimant"], initial["accounts"]["B"])

        # Two tabs can each submit A's choice. Exactly one can settle the task.
        with ThreadPoolExecutor(max_workers=2) as pool:
            first = pool.submit(action, "A", "complete")
            second = pool.submit(action, "A", "complete")
        results = {code: body for code, body in (first.result(), second.result())}
        self.assertEqual(set(results), {200, 409})
        self.assertIsNone(results[200]["result"]["reason"])
        self.assertEqual(results[409]["result"]["reason"], "not claimed")
        for data in results.values():
            state = data["state"]
            self.assertEqual(state["contract"], initial["contract"])
            self.assertEqual((state["status"], state["escrow"], state["balances"]),
                             (2, 0, {"A": 0, "B": 5}))
        self.assertEqual(request("/api/state")[1], results[409]["state"])
