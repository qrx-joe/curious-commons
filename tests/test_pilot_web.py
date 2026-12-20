import json
import secrets
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from http.cookies import SimpleCookie
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from pilot.server import PilotServer
from pilot.store import Store, create_circle


PASSWORD = "local-test-passphrase"
NOW = int(datetime(2026, 12, 20, 1, tzinfo=timezone.utc).timestamp())


class Client:
    def __init__(self, origin):
        self.origin, self.cookie = origin, ""

    def call(self, path, data=None, *, headers=None):
        request = Request(self.origin + path, data=json.dumps(data).encode("utf-8") if data is not None else None,
                          headers={"Content-Type": "application/json", "Cookie": self.cookie, **(headers or {})})
        try:
            response = urlopen(request, timeout=10)
        except HTTPError as error:
            response = error
        with response:
            if response.headers.get("Set-Cookie"):
                cookie = SimpleCookie(response.headers["Set-Cookie"])
                self.cookie = "; ".join(f"{key}={value.value}" for key, value in cookie.items())
            return response.status, json.load(response)


class PilotWebTest(unittest.TestCase):
    def setUp(self):
        self.clock = NOW
        scratch = Path.cwd() / ".pilot"
        scratch.mkdir(exist_ok=True)
        home = TemporaryDirectory(dir=scratch)
        self.addCleanup(home.cleanup)
        self.path = Path(home.name) / "pilot.db"
        self.store = Store(self.path, clock=lambda: self.clock)
        with self.store.connection(write=True) as connection:
            self.circle_id = create_circle(connection, "alice", PASSWORD, "测试圈一", 480)
            self.second_id = create_circle(connection, "dave", PASSWORD, "测试圈二", 0)
        server = PilotServer(0, self.store)
        worker = Thread(target=server.serve_forever, daemon=True)
        worker.start()
        self.addCleanup(server.server_close)
        self.addCleanup(worker.join)
        self.addCleanup(server.shutdown)
        self.origin = f"http://127.0.0.1:{server.server_port}"
        self.root = f"/api/circles/{self.circle_id}"
        self.a = self.login("alice")

    def login(self, name):
        client = Client(self.origin)
        self.assertEqual(client.call("/api/login", {"username": name, "password": PASSWORD})[0], 200)
        return client

    def join(self, name):
        _, invite = self.a.call(self.root + "/invites", {"days": 1, "uses": 1})
        client = Client(self.origin)
        self.assertEqual(client.call("/api/invites/redeem", {"token": invite["token"], "name": name,
                           "username": name, "password": PASSWORD})[0], 200)
        return client

    def payload(self, **extra):
        return {"title": "请用手机试玩一遍首页", "outcome": "说出一个卡住的步骤", "criteria": "写一条优先修改建议",
                "minutes": 15, "category": "playtest", "deadline": "2026-12-21T11:00",
                "private_link": "https://example.com/private", "intent": "publish",
                "request_key": secrets.token_hex(16), **extra}

    def publish(self, client=None, **extra):
        code, result = (client or self.a).call(self.root + "/tasks", self.payload(**extra))
        self.assertEqual(code, 200, result)
        return result["task"]

    def task_path(self, task):
        return self.root + f"/tasks/{task['id']}"

    def test_invites_circle_isolation_and_leaving(self):
        task = self.publish()
        path = self.task_path(task)
        guest = Client(self.origin)
        outsider = self.login("dave")
        self.assertEqual(guest.call(path)[0], 401)
        self.assertEqual(outsider.call(path)[0], 403)
        self.assertEqual(outsider.call(f"/api/circles/{self.second_id}/tasks/{task['id']}")[0], 404)
        self.assertEqual(guest.call("/api/demo", {"role": "a"})[0], 403)
        with self.assertRaises(ValueError):
            Store(self.path, demo=True)

        status, invite = self.a.call(self.root + "/invites", {"uses": 1, "days": 1})
        self.assertEqual(status, 200)
        self.a.call(self.root + f"/invites/{invite['id']}/revoke", {})
        self.assertEqual(outsider.call("/api/invites/redeem", {"token": invite["token"]})[0], 400)
        _, invite = self.a.call(self.root + "/invites", {"uses": 1, "days": 1})
        self.clock += 86400
        self.assertIsNone(outsider.call("/api/me")[1]["user"])
        outsider = self.login("dave")
        self.assertEqual(outsider.call("/api/invites/redeem", {"token": invite["token"]})[0], 400)
        self.a = self.login("alice")
        member = self.join("betty")
        self.assertEqual(member.call(path)[0], 200)
        self.assertEqual(member.call(self.root + "/invites")[0], 403)
        self.assertEqual(member.call(self.root + "/leave", {})[0], 200)
        self.assertEqual(member.call(path)[0], 403)

    def test_private_fulfilment_and_retry(self):
        helper = self.join("betty")
        peer = self.join("charlie")
        payload = self.payload(intent="draft")
        code, result = self.a.call(self.root + "/tasks", payload)
        self.assertEqual(code, 200)
        draft = result["task"]
        path = self.task_path(draft)
        self.assertEqual(helper.call(path)[0], 404)
        code, result = self.a.call(path + "/edit", {**payload, "version": draft["version"], "intent": "publish"})
        self.assertEqual(code, 200, result)
        self.assertEqual(self.a.call(self.root + "/tasks", payload)[1]["task"]["id"], draft["id"])
        self.assertNotIn("private_link", helper.call(path)[1]["task"])
        self.assertEqual(self.a.call(path + "/claim", {})[0], 409)
        self.assertEqual(helper.call(path + "/claim", {})[0], 200)
        self.assertEqual(helper.call(path)[1]["task"]["private_link"], "https://example.com/private")
        self.assertEqual(self.a.call(path + "/edit", payload)[0], 409)
        self.assertEqual(peer.call(path + "/submit", {"body": "不应出现"})[0], 403)
        delivery = {"body": "我卡在首屏入口，建议把按钮移到上面。", "link": "https://example.com/delivery"}
        self.assertEqual(helper.call(path + "/submit", delivery)[0], 200)
        self.assertEqual(helper.call(path + "/submit", delivery)[0], 200)
        self.assertEqual(peer.call(path + "/confirm", {})[0], 403)
        completion = self.a.call(path + "/confirm", {})[1]["task"]["completion"]
        self.assertEqual(self.a.call(path + "/confirm", {})[1]["task"]["completion"], completion)
        seen = helper.call(path)[1]["task"]
        self.assertEqual(seen["completion"], completion)
        self.assertEqual(len(seen["deliveries"]), 1)
        ordinary = peer.call(path)[1]["task"]
        self.assertEqual(ordinary["deliveries"], [])
        self.assertNotIn("completion", ordinary)
        self.assertNotIn("private_link", ordinary)
        with self.store.connection() as connection:
            total = connection.execute("SELECT count(*) FROM events WHERE task_id = ? AND kind = 'completed'", (draft["id"],)).fetchone()[0]
        self.assertEqual(total, 1)

    def test_concurrent_claim_and_server_deadline(self):
        b, c = self.join("betty"), self.join("charlie")
        task = self.publish()
        path = self.task_path(task) + "/claim"
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda client: client.call(path, {}), (b, c)))
        self.assertEqual(sorted(code for code, _ in results), [200, 409])
        self.assertIn("已经被认领", next(result["message"] for code, result in results if code == 409))
        winner = b if results[0][0] == 200 else c
        overdue = self.publish(deadline="2026-12-20T10:00")
        self.clock += 3600
        self.assertEqual(b.call(self.task_path(overdue) + "/claim", {})[0], 409)
        self.clock += 23 * 3600
        winner = self.login("betty" if winner is b else "charlie")
        self.assertEqual(winner.call(self.task_path(task) + "/submit", {"body": "迟到的交付"})[0], 409)
