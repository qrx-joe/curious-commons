"""Verify the favor board over HTTP on a fresh local instance."""

import json
import secrets
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from serve import DemoServer
from pilot.rewards import Rewards
from pilot.server import PilotServer
from pilot.store import DAY, Store
from test_pilot_web import Client


class BoardWebTest(unittest.TestCase):
    def test_pilot_bounty_commits_with_the_task_and_survives_a_new_contract(self):
        scratch = Path(__file__).resolve().parents[1] / ".pilot"
        scratch.mkdir(exist_ok=True)
        now = int(datetime(2026, 12, 20, 1, tzinfo=timezone.utc).timestamp())
        with TemporaryDirectory(dir=scratch) as folder:
            store = Store(Path(folder) / "bounty.sqlite3", demo=True, clock=lambda: now)
            store.seed()
            with PilotServer(0, store, rewards=Rewards()) as server, ThreadPoolExecutor(1) as pool:
                pool.submit(server.serve_forever)
                try:
                    self.check_pilot_bounty(server)
                finally:
                    server.shutdown()

    def check_pilot_bounty(self, server):
        origin = f"http://127.0.0.1:{server.server_port}"
        author, helper, third = (Client(origin) for _ in range(3))
        for client, role in ((author, "a"), (helper, "b"), (third, "c")):
            self.assertEqual(client.call("/api/demo", {"role": role})[0], 200)
        root = "/api/circles/1"

        def balance(client, value, receipts=()):
            self.assertEqual(client.call(root + "/wallet"), (200, {"balance": value, "receipts": list(receipts)}))

        def write(client, endpoint, data):
            status, result = client.call(root + endpoint, data)
            self.assertEqual(status, 200, result)
            return result["task"]

        data = {"request_key": secrets.token_hex(16), "intent": "publish", "title": "试玩 V0.3",
                "outcome": "指出一个卡点", "criteria": "交付一条可复现的反馈", "minutes": 15,
                "deadline": "2026-12-20T11:00", "reward": 11}
        self.assertEqual(author.call(root + "/tasks", data)[1]["error"], "insufficient_credits")
        self.assertEqual(author.call(root + "/tasks")[1]["tasks"], [])
        balance(author, 10)
        task = write(author, "/tasks", {**data, "reward": 5})
        self.assertEqual(write(author, "/tasks", {**data, "reward": 5})["id"], task["id"])
        path = f"/tasks/{task['id']}"
        balance(author, 5)
        task = write(helper, path + "/claim", {"version": task["version"]})
        self.assertEqual(third.call(root + path + "/submit", {"body": "冒领"})[0], 403)
        task = write(helper, path + "/submit", {"version": task["version"], "body": "私密内容" * 100})
        balance(helper, 10)
        self.assertEqual(helper.call(root + path + "/settle_reward", {"version": task["version"]})[1]["error"], "confirmation_open")
        self.assertEqual(helper.call(root + path + "/confirm", {"version": task["version"]})[0], 403)
        complete = write(author, path + "/confirm", {"version": task["version"]})
        self.assertEqual(write(author, path + "/confirm", {"version": task["version"]})["completion"], complete["completion"])
        receipt = {"task": task["id"], "title": data["title"], "reward": 5}
        balance(helper, 15, [receipt])
        balance(third, 10)
        server.rewards = Rewards()
        balance(helper, 15, [receipt])
        refund = write(helper, "/tasks", {**data, "request_key": secrets.token_hex(16), "reward": 12})
        balance(helper, 3, [receipt])
        write(helper, f"/tasks/{refund['id']}/cancel", {"version": refund["version"]})
        balance(helper, 15, [receipt])
        next_task = write(helper, "/tasks", {**data, "request_key": secrets.token_hex(16), "reward": 5})
        next_path = f"/tasks/{next_task['id']}"
        next_task = write(third, next_path + "/claim", {"version": next_task["version"]})
        next_task = write(third, next_path + "/submit", {"version": next_task["version"], "body": "完成校对"})
        later = server.store.clock() + DAY
        server.store.clock = lambda: later
        self.assertEqual(third.call("/api/demo", {"role": "c"})[0], 200)
        write(third, next_path + "/settle_reward", {"version": next_task["version"]})
        balance(third, 15, [{"task": next_task["id"], "title": data["title"], "reward": 5}])

    def test_demo_wallet_reads_only_the_signed_in_role_and_settled_rewards(self):
        scratch = Path(__file__).resolve().parents[1] / ".pilot"
        scratch.mkdir(exist_ok=True)
        with TemporaryDirectory(dir=scratch) as folder, DemoServer(0) as board:
            store = Store(Path(folder) / "wallet.db", demo=True)
            store.seed()
            with PilotServer(0, store, board.server_port) as pilot, ThreadPoolExecutor(2) as pool:
                pool.submit(board.serve_forever)
                pool.submit(pilot.serve_forever)
                try:
                    self.check_wallet(f"http://{board.authority}", f"http://127.0.0.1:{pilot.server_port}")
                finally:
                    pilot.shutdown()
                    board.shutdown()

    def check_wallet(self, board_origin, pilot_origin):
        board = Client(board_origin)
        wallet = Client(pilot_origin)
        path = "/api/circles/1/wallet"
        self.assertEqual(wallet.call(path)[0], 401)
        _, initial = board.call("/api/board")

        def action(role, name, **fields):
            status, result = board.call("/api/board/action", {
                "role": role, "action": name, "session": initial["session"], **fields,
            })
            self.assertEqual(status, 200, result)
            return result

        def expect(balance, receipts):
            self.assertEqual(wallet.call(path), (200, {
                "balance": balance, "receipts": receipts, "board_url": board_origin + "/board.html",
            }))

        _, member_b = wallet.call("/api/demo", {"role": "b"})
        expect(10, [])
        title = "试玩并反馈"
        task = action("A", "publish", title=title, reward=5)["result"]["task"]
        action("B", "claim", task=task)
        action("B", "submit", task=task, note="已提交试玩反馈")
        expect(10, [])
        action("A", "confirm", task=task)
        expect(15, [{"task": task, "title": title, "reward": 5}])
        self.assertEqual(wallet.call("/api/demo", {"role": "a"})[0], 200)
        self.assertEqual(wallet.call(path, headers={"X-Pilot-Viewer": str(member_b["user"]["id"])})[0], 409)
        expect(5, [])
        self.assertEqual(board.call("/api/board/restart", {"session": initial["session"]})[0], 200)
        self.assertEqual(wallet.call("/api/demo", {"role": "b"})[0], 200)
        expect(10, [])

    def test_favors_share_one_ledger_without_touching_the_single_task_demo(self):
        with DemoServer(0) as server:
            worker = Thread(target=server.serve_forever, daemon=True)
            worker.start()
            try:
                self.check_board(f"http://{server.authority}")
            finally:
                server.shutdown()
                worker.join()

    def check_board(self, origin):
        def request(path, payload=None, headers=None):
            data = json.dumps(payload).encode("utf-8") if payload is not None else None
            req = Request(origin + path, data=data, headers=headers or {})
            try:
                response = urlopen(req, timeout=5)
            except HTTPError as error:
                response = error
            with response:
                return response.status, json.load(response)

        def page(path):
            try:
                response = urlopen(Request(origin + path), timeout=5)
            except HTTPError as error:
                response = error
            with response:
                return response.status, response.headers.get_content_type()

        def action(role, act, *, session=None, origin=None, **fields):
            payload = {"role": role, "action": act,
                       "session": initial["session"] if session is None else session, **fields}
            headers = {"Content-Type": "application/json"}
            if origin is not None:
                headers["Origin"] = origin
            return request("/api/board/action", payload, headers)

        def restart(session, **headers):
            return request("/api/board/restart", {"session": session},
                           {"Content-Type": "application/json", **headers})

        # The board page is served with its assets. Server sources are not.
        for path, kind in (("/board.html", "text/html"), ("/board.css", "text/css"),
                           ("/board.js", "text/javascript")):
            self.assertEqual(page(path), (200, kind), path)
        self.assertEqual(page("/board.py")[0], 404)

        status, initial = request("/api/board")
        self.assertEqual(status, 200)
        self.assertEqual((initial["balances"], initial["escrow"], initial["supply"], initial["tasks"]),
                         ({"A": 10, "B": 10, "C": 10, "D": 0}, 0, 30, []))
        status, single = request("/api/state")
        self.assertEqual((single["status"], single["escrow"]), (0, 5))

        # Malformed input is refused before any contract call.
        self.assertEqual(request("/api/board/action", {"role": "A", "action": "publish",
                                                       "title": "没有会话", "reward": 5},
                                 {"Content-Type": "application/json"})[0], 400)
        self.assertEqual(action("E", "claim", task=0)[0], 400)
        self.assertEqual(action("B", "claim", task=0, origin="https://example.com")[0], 403)
        self.assertEqual(action("B", "claim", task=True)[0], 400)
        self.assertEqual(action("B", "claim", task=0, note="多余字段")[0], 400)
        self.assertEqual(action("A", "publish", title="长" * 22, reward=5)[0], 400)
        self.assertEqual(action("A", "publish", title="标题", reward=True)[0], 400)
        self.assertEqual(action("A", "fast_forward", task=0)[0], 400)
        self.assertEqual(request("/api/board")[1], initial)

        # A non-member and an empty title are left for the contract to refuse.
        status, outsider = action("D", "publish", title="外部任务", reward=5)
        self.assertEqual((status, outsider["result"]["reason"]), (409, "not a member"))
        status, empty = action("A", "publish", title="", reward=5)
        self.assertEqual((status, empty["result"]["reason"]), (409, "title required"))
        self.assertEqual(empty["state"]["balances"], initial["balances"])

        status, published = action("A", "publish", title="帮我用手机试玩网页", reward=5)
        self.assertEqual(status, 200)
        task = published["state"]["tasks"][0]
        self.assertEqual(published["result"]["task"], task["id"])
        self.assertEqual((task["requester"], task["helper"], task["reward"], task["status"]),
                         ("A", None, 5, 0))
        self.assertEqual((published["state"]["balances"]["A"], published["state"]["escrow"]), (5, 5))

        # Text at the contract's limit passes. One byte more is stopped by the server,
        # because the contract refuses it without a readable reason.
        self.assertEqual(action("A", "publish", title="x" * 64, reward=1)[0], 200)
        self.assertEqual(action("A", "publish", title="x" * 65, reward=1), (400, {"error": "text too long"}))
        self.assertEqual(action("B", "claim", task=1)[0], 200)
        self.assertEqual(action("B", "submit", task=1, note="说" * 33), (400, {"error": "text too long"}))
        self.assertEqual(action("B", "submit", task=1, note="说" * 32)[0], 200)

        # First favor: B delivers, then two tabs of A race to confirm it.
        self.assertEqual(action("B", "claim", task=0)[0], 200)
        status, early = action("A", "confirm", task=0)
        self.assertEqual((status, early["result"]["reason"]), (409, "not submitted"))
        self.assertEqual(action("B", "submit", task=0, note="试玩 10 分钟，卡在登录页")[0], 200)
        status, dodge = action("A", "cancel", task=0)
        self.assertEqual((status, dodge["result"]["reason"]), (409, "cannot cancel"))
        with ThreadPoolExecutor(max_workers=2) as pool:
            first = pool.submit(action, "A", "confirm", task=0)
            second = pool.submit(action, "A", "confirm", task=0)
        results = {code: body for code, body in (first.result(), second.result())}
        self.assertEqual(set(results), {200, 409})
        self.assertIsNone(results[200]["result"]["reason"])
        self.assertEqual(results[409]["result"]["reason"], "not submitted")
        for data in results.values():
            state = data["state"]
            self.assertEqual(state["contract"], initial["contract"])
            self.assertEqual((state["balances"]["B"], state["escrow"]), (15, 1))

        # B spends what was earned, so the same credits reach C.
        self.assertEqual(action("B", "publish", title="帮我校对英文简介", reward=5)[0], 200)
        self.assertEqual(action("C", "claim", task=2)[0], 200)
        self.assertEqual(action("C", "submit", task=2, note="简介第 2 句的时态已改")[0], 200)
        status, confirmed = action("B", "confirm", task=2)
        self.assertEqual((status, confirmed["state"]["tasks"][2]["closed_by"]), (200, "B"))
        self.assertEqual(confirmed["state"]["balances"], {"A": 4, "B": 10, "C": 15, "D": 0})

        # An unanswered delivery pays out only after the clock passes the confirmation window.
        self.assertEqual(action("C", "publish", title="帮我搬一箱书", reward=5)[0], 200)
        self.assertEqual(action("A", "claim", task=3)[0], 200)
        self.assertEqual(action("A", "submit", task=3, note="书已放到楼下")[0], 200)
        status, waiting = action("A", "settle_after_timeout", task=3)
        self.assertEqual((status, waiting["result"]["reason"]), (409, "confirmation window open"))
        self.assertEqual((waiting["state"]["now"], waiting["state"]["skips"]), (initial["now"], 0))
        status, moved = action("C", "fast_forward")
        self.assertEqual((status, moved["state"]["now"] - initial["now"], moved["state"]["skips"]),
                         (200, 86400, 1))
        status, settled = action("A", "settle_after_timeout", task=3)
        self.assertEqual((status, settled["state"]["tasks"][3]["closed_by"]), (200, "A"))
        self.assertEqual(settled["state"]["balances"], {"A": 9, "B": 10, "C": 10, "D": 0})
        # Task 1 was delivered but never confirmed, so its reward is still held.
        self.assertEqual(settled["state"]["escrow"], 1)
        self.assertEqual(sum(settled["state"]["balances"].values()) + settled["state"]["escrow"],
                         settled["state"]["supply"])
        self.assertEqual(len(settled["state"]["history"]), 22)

        # The board's clock, accounts and writes leave the single-task demo as it was.
        after = request("/api/state")[1]
        self.assertEqual((after["session"], after["status"], after["escrow"], after["history"]),
                         (single["session"], 0, 5, []))

        old_session = settled["state"]["session"]
        self.assertEqual(request("/api/board/restart", {"role": "A"},
                                 {"Content-Type": "application/json"})[0], 400)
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
        self.assertEqual((fresh["balances"], fresh["escrow"], fresh["tasks"], fresh["history"], fresh["skips"]),
                         ({"A": 10, "B": 10, "C": 10, "D": 0}, 0, [], [], 0))

        # Even a valid write from an old tab must leave the fresh board untouched.
        self.assertEqual(action("B", "claim", task=0, session=old_session), (409, restarts[409]))
        self.assertEqual(request("/api/board")[1], fresh)
        self.assertEqual(action("A", "publish", title="重新开始", reward=5, session=fresh["session"])[0], 200)

    def test_board_stops_accepting_tasks_once_full(self):
        with DemoServer(0) as server:
            worker = Thread(target=server.serve_forever, daemon=True)
            worker.start()
            try:
                origin = f"http://{server.authority}"

                def action(**fields):
                    payload = {"role": "A", "session": session, **fields}
                    req = Request(origin + "/api/board/action",
                                  data=json.dumps(payload).encode("utf-8"),
                                  headers={"Content-Type": "application/json"})
                    try:
                        response = urlopen(req, timeout=5)
                    except HTTPError as error:
                        response = error
                    with response:
                        return response.status, json.load(response)

                session = json.load(urlopen(origin + "/api/board", timeout=5))["session"]
                # A cancelled task returns its credit, so one credit can be published again and again.
                for task_id in range(50):
                    self.assertEqual(action(action="publish", title="占位", reward=1)[0], 200)
                    self.assertEqual(action(action="cancel", task=task_id)[0], 200)
                status, full = action(action="publish", title="第 51 个", reward=1)
                self.assertEqual((status, full["error"], len(full["state"]["tasks"])),
                                 (409, "board full", 50))
                # The refused publish left the credit where it was.
                self.assertEqual(full["state"]["balances"]["A"], 10)
            finally:
                server.shutdown()
                worker.join()
