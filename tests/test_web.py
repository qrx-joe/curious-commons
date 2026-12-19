"""Verify HTTP validation, competing operations and replay on local instances."""

import json
import unittest
from concurrent.futures import ThreadPoolExecutor
from threading import Thread
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from serve import DemoServer


class WebTest(unittest.TestCase):
    def test_settle_once_and_restart_on_a_fresh_instance(self):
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

        def action(role, method, *, session=None, **headers):
            payload = {"role": role, "action": method}
            if session is not None:
                payload["session"] = session
            return request("/api/action", payload, {"Content-Type": "application/json", **headers})

        def restart(session, **headers):
            return request("/api/restart", {"session": session},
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

        old_session = initial["session"]
        self.assertEqual(restart(None)[0], 400)
        self.assertEqual(restart(old_session, Origin="https://example.com")[0], 403)

        # Concurrent restarts from one screen must activate only one new instance.
        with ThreadPoolExecutor(max_workers=2) as pool:
            first = pool.submit(restart, old_session)
            second = pool.submit(restart, old_session)
        restarts = {code: body for code, body in (first.result(), second.result())}
        self.assertEqual(set(restarts), {200, 409})
        fresh = restarts[200]["state"]
        self.assertEqual(restarts[409], {"error": "session changed", "state": fresh})
        self.assertNotEqual(fresh["session"], old_session)
        self.assertNotEqual(fresh["contract"], initial["contract"])
        self.assertEqual(fresh["accounts"], initial["accounts"])
        self.assertEqual(fresh["claimant"], initial["claimant"])
        self.assertEqual((fresh["status"], fresh["escrow"], fresh["balances"], fresh["history"]),
                         (0, 5, {"A": 0, "B": 0}, []))

        # Even a valid claim from an old tab must leave the fresh task untouched.
        self.assertEqual(action("B", "claim", session=old_session), (409, restarts[409]))
        self.assertEqual(request("/api/state")[1], fresh)
        self.assertEqual(action("B", "claim", session=fresh["session"])[0], 200)
        status, replayed = action("A", "complete", session=fresh["session"])
        self.assertEqual(status, 200)
        self.assertEqual(replayed["state"]["balances"], {"A": 0, "B": 5})
