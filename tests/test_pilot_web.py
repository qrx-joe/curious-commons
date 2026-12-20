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

from pilot.insights import purge_due
from pilot.server import PilotServer
from pilot.store import DAY, Store, create_circle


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
        check = "/api/invites/status"
        headers = {"X-Pilot-Invite": invite["token"]}
        self.assertEqual(guest.call(check)[0], 400)
        self.assertEqual(guest.call(check, headers=headers), (200, {"available": True}))
        self.assertEqual(guest.call(check, headers=headers), (200, {"available": True}))
        self.assertEqual(self.a.call(self.root + "/invites")[1]["invitations"][0]["remaining"], 1)
        for _ in range(2):
            self.assertEqual(self.a.call(self.root + f"/invites/{invite['id']}/revoke", {})[0], 200)
        self.assertEqual(sum(e["kind"] == "invite_revoked" for e in self.a.call(self.root + "/audit")[1]["events"]), 1)
        self.assertEqual(guest.call(check, headers=headers)[0], 400)
        self.assertEqual(outsider.call("/api/invites/redeem", {"token": invite["token"]})[0], 400)
        _, invite = self.a.call(self.root + "/invites", {"uses": 1, "days": 1})
        self.clock += 86400
        self.assertEqual(guest.call(check, headers={"X-Pilot-Invite": invite["token"]})[0], 400)
        self.assertIsNone(outsider.call("/api/me")[1]["user"])
        outsider = self.login("dave")
        self.assertEqual(outsider.call("/api/invites/redeem", {"token": invite["token"]})[0], 400)
        self.a = self.login("alice")
        member = self.join("betty")
        self.assertEqual(member.call(path)[0], 200)
        self.assertEqual(member.call(self.root + "/invites")[0], 403)
        self.assertEqual(member.call(path, headers={"X-Pilot-Viewer": "999"})[1]["error"], "viewer_changed")
        abandoned = self.task_path(self.publish(member))
        self.assertEqual(member.call(self.root + "/leave", {})[0], 200)
        self.assertEqual(member.call(path)[0], 403)
        self.assertFalse(self.a.call(abandoned)[1]["task"]["claimable"])
        self.assertEqual(self.a.call(abandoned + "/claim", {})[1]["error"], "author_left")
        self.assertEqual(self.a.call(self.root + "/tasks?available=1")[1]["tasks"], [])
        self.assertIn("author_left", self.a.call(self.root + "/queue")[1]["cases"][0]["reasons"])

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

    def test_retries_do_not_apply_to_a_new_task_version(self):
        b = self.join("betty")
        draft = self.publish(intent="draft")
        path = self.task_path(draft)
        publish = self.payload(version=draft["version"])
        code, published = self.a.call(path + "/edit", publish)
        self.assertEqual(code, 200)
        self.assertEqual(self.a.call(path + "/edit", publish), (200, published))
        code, claimed = b.call(path + "/claim", {"version": published["task"]["version"]})
        self.assertEqual(code, 200)
        submit = {"body": "第一版交付", "version": claimed["task"]["version"]}
        code, initial = b.call(path + "/submit", submit)
        self.assertEqual(code, 200)
        self.assertEqual(b.call(path + "/submit", submit), (200, initial))
        initial_version = initial["task"]["version"]
        code, revision = self.a.call(path + "/revise", {"reason": "请补建议", "version": initial_version})
        self.assertEqual(code, 200)
        self.assertEqual(b.call(path + "/submit", submit)[1]["error"], "version_changed")
        code, updated = b.call(path + "/submit", {"body": "第二版交付", "version": revision["task"]["version"]})
        self.assertEqual(code, 200)
        self.assertEqual(self.a.call(path + "/confirm", {"version": initial_version})[1]["error"], "version_changed")
        fresh = {"version": updated["task"]["version"]}
        code, done = self.a.call(path + "/confirm", fresh)
        self.assertEqual(code, 200)
        self.assertEqual(self.a.call(path + "/confirm", fresh), (200, done))
        self.assertEqual(len(done["task"]["deliveries"]), 2)

    def test_reopening_keeps_original_terms_and_claim_source_history(self):
        b, c = self.join("betty"), self.join("charlie")
        for source in ("host", "demo"):
            with self.subTest(source=source):
                path = self.task_path(self.publish())
                self.assertEqual(b.call(path + "/claim", {"source": source})[0], 200)
                self.assertEqual(b.call(path + "/abandon", {})[0], 200)
                _, reopened = self.a.call(path + "/reopen", {"keep_deadline": True})
                self.assertEqual(self.a.call(path + "/edit", self.payload(title="更改验收目标", version=reopened["task"]["version"]))[1].get("error"), "task_locked")
                self.assertEqual(c.call(path + "/claim", {})[0], 200)
                self.assertEqual(c.call(path + "/submit", {"body": "按原条件交付"})[0], 200)
                self.assertEqual(self.a.call(path + "/confirm", {})[0], 200)
        _, summary = self.a.call(self.root + "/summary")
        self.assertEqual(summary["demo_excluded"], 1)
        self.assertEqual(summary["natural"]["requests"], 0)
        self.assertEqual(summary["host"]["completed"], 1)

    def test_revision_window_and_unanswered_delivery(self):
        helper = self.join("betty")
        path = self.task_path(self.publish(deadline="2026-12-20T10:00"))
        self.assertEqual(helper.call(path + "/claim", {})[0], 200)
        self.assertEqual(helper.call(path + "/submit", {"body": "入口容易找到。"})[0], 200)
        self.assertEqual(self.a.call(path + "/revise", {"reason": ""})[0], 400)
        self.assertEqual(self.a.call(path + "/revise", {"reason": "请补一条优先修改建议。"})[0], 200)
        self.assertEqual(helper.call(path)[1]["task"]["due"], NOW + 86400)
        self.clock += 3600
        self.assertEqual(helper.call(path + "/submit", {"body": "建议提高次级按钮的对比度。"})[0], 200)
        self.assertEqual(self.a.call(path + "/revise", {"reason": "再次补充"})[0], 409)
        self.clock += 2 * 86400
        self.a = self.login("alice")
        self.assertEqual(self.a.call(path)[1]["task"]["state"], "pending")
        _, queue = self.a.call(self.root + "/queue")
        self.assertIn("confirmation_expired", queue["cases"][0]["reasons"])
        self.assertEqual(self.a.call(path + "/admin_close", {})[0], 400)
        self.assertEqual(self.a.call(path + "/admin_close", {"reason": "联系后仍未取得确认。"})[0], 200)
        closed = self.a.call(path)[1]["task"]
        self.assertEqual(closed["state"], "closed")
        self.assertIsNone(closed["completion"])

    def test_timeout_reopening_and_private_reports(self):
        b, c = self.join("betty"), self.join("charlie")
        task = self.publish(deadline="2026-12-20T10:00")
        path = self.task_path(task)
        self.assertEqual(b.call(path + "/claim", {})[0], 200)
        self.clock += 3600
        self.assertEqual(b.call(path + "/submit", {"body": "已过期"})[0], 409)
        self.assertEqual(self.a.call(path + "/admin_release", {"reason": "超时后释放占位。"})[0], 200)
        self.assertEqual(b.call(path + "/reopen", {"keep_deadline": True})[0], 403)
        self.assertEqual(self.a.call(path + "/reopen", {"keep_deadline": True})[0], 400)
        self.assertEqual(self.a.call(path + "/reopen", {"deadline": "2026-12-20T12:00"})[0], 200)
        self.assertEqual(b.call(path + "/submit", {"body": "旧帮手不可提交"})[0], 403)
        self.assertEqual(c.call(path + "/claim", {})[0], 200)
        self.assertEqual(c.call(path + "/abandon", {})[1]["task"]["state"], "reopen")
        self.assertEqual(self.a.call(path + "/reopen", {"keep_deadline": True})[0], 200)
        note = "仅举报人及管理员可见的说明"
        self.assertEqual(b.call(path + "/report", {"kind": "privacy", "note": note})[0], 200)
        self.assertEqual(b.call(path)[1]["my_report"]["note"], note)
        self.assertIsNone(c.call(path)[1]["my_report"])
        self.assertEqual(c.call(self.root + "/mine")[1]["reports"], [])
        self.assertNotIn(note, str(b.call(self.root + "/mine")[1]["reports"]))
        self.assertEqual(c.call(self.root + "/queue")[0], 403)
        self.assertIn(note, str(self.a.call(self.root + "/queue")[1]))
        self.assertNotIn(note, str(self.a.call(self.root + "/audit")[1]))
        self.assertEqual(self.a.call(path + "/admin_remove", {"reason": "资料不宜继续流通。"})[0], 200)
        report = b.call(self.root + "/mine")[1]["reports"][0]
        self.assertEqual(report["title"], "已下架的请求")
        self.assertIsNotNone(report["resolved_at"])
        self.assertEqual(b.call(path)[1]["my_report"]["note"], note)
        self.assertNotIn("outcome", c.call(path)[1]["task"])
        self.assertEqual(c.call(path + "/claim", {})[0], 409)

    def test_supply_expiry_third_party_claim_and_private_thanks(self):
        b, c = self.join("betty"), self.join("charlie")
        offers = self.root + "/offers"
        supply = {"category": "playtest", "direction": "可以试手机网页", "boundary": "只走一个路径",
                  "days": 1, "request_key": secrets.token_hex(16)}
        self.assertEqual(b.call(offers + "/mine", supply)[0], 200)
        self.clock += 60
        self.assertEqual(b.call(offers + "/mine", supply)[1]["offer"]["expires"], NOW + DAY)
        self.assertEqual(len(self.a.call(offers + "?category=playtest")[1]["offers"]), 1)
        self.assertEqual(self.a.call(offers + "?category=pitch")[1]["offers"], [])
        path = self.task_path(self.publish(category="playtest"))
        self.assertEqual(self.a.call(path + "/thank", {"body": "谢谢"})[0], 409)
        self.assertEqual(c.call(path + "/claim", {})[0], 200)
        self.assertEqual(b.call(offers + "/status", {"state": "withdrawn"})[0], 200)
        self.assertEqual(self.a.call(offers)[1]["offers"], [])
        self.assertTrue(c.call(path)[1]["task"]["helping"])
        self.assertEqual(c.call(path + "/submit", {"body": "提供一处卡点和一个修改建议"})[0], 200)
        self.assertEqual(self.a.call(path + "/confirm", {})[0], 200)
        self.assertIsNone(c.call(path)[1]["thanks"])
        thank = self.a.call(path + "/thank", {"body": "谢谢你发现入口的问题。"})[1]["thanks"]
        self.assertEqual(self.a.call(path + "/thank", {"body": "不同内容的重试"})[1]["thanks"], thank)
        self.assertEqual(c.call(path)[1]["thanks"], thank)
        self.assertIsNone(b.call(path)[1]["thanks"])
        self.assertEqual(self.a.call(path + "/withdraw_thanks", {})[0], 200)
        self.assertIsNone(c.call(path)[1]["thanks"])
        self.assertEqual(b.call(offers + "/mine", {**supply, "request_key": secrets.token_hex(16)})[0], 200)
        self.clock += DAY
        self.assertEqual(self.login("alice").call(offers)[1]["offers"], [])

    def test_role_changes_separate_hosted_and_demo_and_purge_private_originals(self):
        b, c = self.join("betty"), self.join("charlie")

        def complete(author, helper, *, claim_source="self", **options):
            path = self.task_path(self.publish(client=author, **options))
            self.assertEqual(helper.call(path + "/claim", {"source": claim_source})[0], 200)
            self.assertEqual(helper.call(path + "/submit", {"body": "仅当事人可见的交付"})[0], 200)
            self.assertEqual(author.call(path + "/confirm", {})[0], 200)
            return path

        first = complete(self.a, b)
        complete(b, c)
        complete(c, self.a, claim_source="host", in_event=True)
        complete(c, b)  # This helper was also C's earlier requester. No extra conversion.
        complete(b, self.a, source="demo")
        self.assertEqual(self.a.call(first + "/pilot_record", {"host_minutes": 9})[0], 200)
        _, summary = self.a.call(self.root + "/summary")
        self.assertEqual(summary["natural"], {"requests": 3, "completed": 3, "role_changes": 1, "first_claim_seconds": 0})
        self.assertEqual(summary["host"], {"requests": 1, "completed": 1, "role_changes": 1, "first_claim_seconds": 0})
        self.assertEqual(summary["demo_excluded"], 1)
        self.assertEqual(summary["activity"], {"organized": 1, "outside": 3})
        self.assertEqual(summary["host_minutes"], 9)
        self.assertNotIn("仅当事人", json.dumps(summary, ensure_ascii=False))
        self.assertEqual(b.call(self.root + "/summary")[0], 403)
        self.assertEqual(self.a.call(first + "/thank", {"body": "试点私密感谢"})[0], 200)
        self.assertEqual(c.call(first + "/report", {"kind": "other", "note": "试点私密举报"})[0], 200)
        self.assertEqual(self.a.call(self.root + "/end", {"confirmed": True})[1]["purge_after"], NOW + 29 * DAY)
        self.assertEqual(self.a.call(first + "/admin_remove", {"reason": "试点结束后再写入"})[0], 409)
        self.assertEqual(purge_due(self.store), 0)
        self.clock += 29 * DAY
        purge_due(self.store)
        self.assertEqual(purge_due(self.store), 0)
        result = self.login("alice").call(first)[1]
        self.assertEqual(result["task"]["deliveries"], [])
        self.assertEqual(result["task"]["private_link"], "")
        self.assertEqual(result["thanks"]["body"], "")
        self.assertEqual(self.login("charlie").call(first)[1]["my_report"]["note"], "")
        self.assertIsNotNone(result["task"]["completion"])
