"""Local HTTP entry point for the SQLite-based private-circle pilot."""

import argparse
import getpass
import json
import re
import sqlite3
from http.cookies import CookieError, SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from . import cards, insights, moderation, tasks, wallet
from .store import (DAY, Problem, SESSION_TTL, Store, available_invite, create_circle, end_session, ensure, integer, issue_invite,
                    invitation_list, leave_circle, login, membership, redeem_invite, revoke_invite,
                    session_user, start_session, viewer)


ROOT = Path(__file__).resolve().parents[1]
JSON = "application/json; charset=utf-8"
STATIC = {
    "/": (ROOT / "pilot" / "web" / "index.html", "text/html; charset=utf-8"),
    "/pilot.css": (ROOT / "pilot" / "web" / "pilot.css", "text/css; charset=utf-8"),
    "/pilot.js": (ROOT / "pilot" / "web" / "pilot.js", "text/javascript; charset=utf-8"),
    "/ui.js": (ROOT / "pilot" / "web" / "ui.js", "text/javascript; charset=utf-8"),
    "/requests.js": (ROOT / "pilot" / "web" / "requests.js", "text/javascript; charset=utf-8"),
    "/admin.js": (ROOT / "pilot" / "web" / "admin.js", "text/javascript; charset=utf-8"),
    "/commons-table.webp": (ROOT / "pilot" / "web" / "commons-table.webp", "image/webp"),
    "/commons.webp": (ROOT / "web" / "assets" / "mutual-aid.webp", "image/webp"),
    "/shared.css": (ROOT / "web" / "styles.css", "text/css; charset=utf-8"),
}
CIRCLE_ROUTE = re.compile(r"/api/circles/([1-9]\d{0,8})(/.*)?")
TASK_ROUTE = re.compile(r"/tasks/([1-9]\d{0,8})(?:/([a-z_]+))?")
INVITE_ROUTE = re.compile(r"/invites/([1-9]\d{0,8})/revoke")
REPORT_ROUTE = re.compile(r"/reports/([1-9]\d{0,8})/resolve")
QUEUE_ROUTE = re.compile(r"/queue/([1-9]\d{0,8})")
PROMOTE_ROUTE = re.compile(r"/members/([1-9]\d{0,8})/promote")


class PilotServer(ThreadingHTTPServer):
    def __init__(self, port, store, favor_board_port=8000, rewards=None):
        super().__init__(("127.0.0.1", port), Handler)
        self.store = store
        self.favor_board_port = favor_board_port
        self.rewards = rewards
        self.cookie = "cc_pilot_demo" if store.demo else "cc_pilot"
        self.next_cleanup = store.clock() + 3600

    def service_actions(self):
        now = self.store.clock()
        if now >= self.next_cleanup:
            try:
                insights.purge_due(self.store)
            except sqlite3.OperationalError:
                self.next_cleanup = now + 60
            else:
                self.next_cleanup = now + 3600


class Handler(BaseHTTPRequestHandler):
    timeout = 10

    def log_request(self, code="-", size="-"):
        # Do not record invitation links or arbitrary request URLs in the console.
        pass

    def send(self, status, content_type, body, cookie=None):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy", "default-src 'self'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
        if cookie is not None:
            age = SESSION_TTL if cookie else 0
            self.send_header("Set-Cookie", f"{self.server.cookie}={cookie}; Max-Age={age}; Path=/; HttpOnly; SameSite=Strict")
        self.end_headers()
        self.wfile.write(body)

    def get_token(self):
        try:
            cookie = SimpleCookie(self.headers.get("Cookie", "")).get(self.server.cookie)
            return cookie.value if cookie else None
        except CookieError:
            return None

    def read_body(self):
        ensure(self.headers.get_content_type() == "application/json", 415, "content_type", "请发送 JSON 请求。")
        try:
            size = int(self.headers.get("Content-Length", "0"))
            ensure(0 < size <= 16384, 400, "body_size", "请求内容为空或过长。")
            data = json.loads(self.rfile.read(size))
        except (ValueError, TimeoutError) as error:
            raise Problem(400, "invalid_json", "无法读取请求。") from error
        ensure(isinstance(data, dict), 400, "invalid_json", "请求需要是 JSON 对象。")
        return data

    def do_GET(self):
        self.handle_request(False)

    def do_POST(self):
        self.handle_request(True)

    def handle_request(self, write):
        host = self.headers.get("Host")
        try:
            try:
                target = urlsplit(self.path)
            except ValueError as error:
                raise Problem(400, "invalid_path", "请求路径无效。") from error
            ensure(host in (f"127.0.0.1:{self.server.server_port}", f"localhost:{self.server.server_port}"),
                   403, "invalid_host", "请使用本地工作台地址。")
            if not write and target.path in STATIC:
                file, mime = STATIC[target.path]
                ensure(file.is_file(), 404, "not_found", "页面尚未接入。")
                self.send(200, mime, file.read_bytes())
                return
            if write:
                ensure(self.headers.get("Origin") in (None, f"http://{host}"), 403, "invalid_origin", "请从当前工作台操作。")
            ensure(target.path.startswith("/api/"), 404, "not_found", "没有找到这个入口。")
            values = self.read_body() if write else {}
            token = self.get_token()
            with self.server.store.connection(write=write) as connection:
                now = self.server.store.clock()
                user = session_user(connection, token, now)
                result, cookie = self.dispatch(connection, target, write, user, token, now, values)
            self.send(200, JSON, json.dumps(result, ensure_ascii=False).encode("utf-8"), cookie)
        except Problem as error:
            self.send(error.status, JSON, json.dumps({"error": error.code, "message": error.message}, ensure_ascii=False).encode("utf-8"))
        except (BrokenPipeError, ConnectionAbortedError, ConnectionResetError):
            return
        except sqlite3.Error as error:
            self.log_error("Database error: %s", getattr(error, "sqlite_errorname", type(error).__name__))
            busy = getattr(error, "sqlite_errorname", "") in ("SQLITE_BUSY", "SQLITE_LOCKED")
            self.send(503 if busy else 500, JSON, b'{"error":"database_error"}')

    def dispatch(self, connection, target, write, user, token, now, data):
        path = target.path
        demo = self.server.store.demo
        if path == "/api/me" and not write:
            return {**viewer(connection, user), "demo_server": demo, "reward_tasks": bool(self.server.rewards)}, None
        if path == "/api/login" and write:
            ensure(not demo, 403, "demo_only", "请选择一个演示身份。")
            user = login(connection, data)
            return viewer(connection, user), start_session(connection, user["id"], token, now)
        if path == "/api/logout" and write:
            end_session(connection, token)
            return {"ok": True}, ""
        if path == "/api/demo" and write:
            ensure(demo and data.get("role") in ("a", "b", "c"), 403, "demo_only", "演示身份只在演示服务可用。")
            user = connection.execute("SELECT * FROM users WHERE username = ? AND demo = 1", (f"demo-{data['role']}",)).fetchone()
            result = {**viewer(connection, user), "reward_tasks": bool(self.server.rewards)}
            return result, start_session(connection, user["id"], token, now)
        if path == "/api/invites/status" and not write:
            ensure(not demo, 403, "demo_only", "真实邀请请在试点服务使用。")
            available_invite(connection, self.headers.get("X-Pilot-Invite"), now)
            return {"available": True}, None
        if path == "/api/invites/redeem" and write:
            ensure(not demo, 403, "demo_only", "真实邀请请在试点服务使用。")
            user, circle_id, joined = redeem_invite(connection, user, data, now)
            if joined:
                tasks.event(connection, circle_id, user["id"], "joined", now)
            return {**viewer(connection, user), "joined": circle_id}, start_session(connection, user["id"], token, now)

        match = CIRCLE_ROUTE.fullmatch(path)
        ensure(match, 404, "not_found", "没有找到这个入口。")
        ensure(user is not None, 401, "login_required", "请用邀请加入圈子或登录。")
        expected = self.headers.get("X-Pilot-Viewer")
        ensure(expected is None or expected == str(user["id"]), 409, "viewer_changed", "账号已切换，请重新选择任务。")
        circle_id, path = int(match[1]), match[2] or "/"
        circle = membership(connection, circle_id, user["id"])
        result = self.circle_route(connection, circle, path, write, user, now, data, parse_qs(target.query))
        return result, None

    def require_rewards(self, user):
        ensure(user["demo"] and self.server.rewards is not None, 409, "rewards_disabled", "请在 V0.3 本地积分演示中操作悬赏。")

    def reward_amount(self, user, data, default=0):
        reward = integer(data.get("reward", default), "悬赏积分（0–30 分）", 0, 30)
        if reward:
            self.require_rewards(user)
        return reward

    def circle_route(self, connection, circle, path, write, user, now, data, query):
        circle_id = circle["id"]
        if path == "/wallet" and not write:
            if self.server.rewards is not None:
                return self.server.rewards.read(connection, circle_id, user)
            ensure(connection.execute("SELECT 1 FROM demo_bounties LIMIT 1").fetchone() is None,
                   409, "rewards_disabled", "请开启 V0.3 本地积分演示查看这个账本。")
            return wallet.read(self.server.favor_board_port, user)
        if path == "/leave" and write:
            leave_circle(connection, circle, user["id"])
            tasks.event(connection, circle_id, user["id"], "left", now)
            return viewer(connection, user)
        if path == "/invites":
            membership(connection, circle_id, user["id"], admin=True)
            if write:
                tasks.writable(circle)
                result = issue_invite(connection, circle_id, data, now)
                tasks.event(connection, circle_id, user["id"], "invite_issued", now)
                return result
            return {"invitations": invitation_list(connection, circle_id)}
        invite = INVITE_ROUTE.fullmatch(path)
        if invite and write:
            membership(connection, circle_id, user["id"], admin=True)
            if revoke_invite(connection, circle_id, int(invite[1])):
                tasks.event(connection, circle_id, user["id"], "invite_revoked", now)
            return {"ok": True}
        if path == "/tasks":
            if write:
                reward = self.reward_amount(user, data)
                created = tasks.create(connection, circle, user, data, now, reward)
                if reward and created["state"] == "open":
                    self.server.rewards.validate(connection)
                return {"task": tasks.view(connection, created, user, now)}
            return {"tasks": tasks.browse(connection, circle, user, now, query.get("available") == ["1"])}
        if path == "/mine" and not write:
            return {**tasks.mine(connection, circle, user, now), "reports": moderation.my_reports(connection, circle_id, user)}
        if path == "/offers" and not write:
            return {"offers": cards.list_offers(connection, circle, query.get("category", [None])[0], now),
                    "own": cards.own_offer(connection, circle, user)}
        if path == "/offers/mine" and write:
            return {"offer": cards.save_offer(connection, circle, user, data, now)}
        if path == "/offers/status" and write:
            return {"offer": cards.offer_status(connection, circle, user, data)}
        if path == "/summary" and not write:
            membership(connection, circle_id, user["id"], admin=True)
            return insights.summary(connection, circle_id)
        if path == "/end" and write:
            membership(connection, circle_id, user["id"], admin=True)
            ensure(not user["demo"], 409, "demo_only", "演示圈子不会结束试点。")
            ensure(data.get("confirmed") is True, 400, "confirm_end", "请明确确认结束试点。")
            insights.end_trial(connection, circle, user, now)
            return {"purge_after": (circle["ended_at"] if circle["ended_at"] is not None else now) + insights.PURGE_AFTER}
        if path == "/queue" and not write:
            membership(connection, circle_id, user["id"], admin=True)
            return moderation.queue(connection, circle_id, now)
        if path == "/audit" and not write:
            membership(connection, circle_id, user["id"], admin=True)
            return moderation.audit(connection, circle_id)
        queued_task = QUEUE_ROUTE.fullmatch(path)
        if queued_task and not write:
            membership(connection, circle_id, user["id"], admin=True)
            task = tasks.task_row(connection, circle_id, int(queued_task[1]))
            return moderation.context(connection, task, now)
        report = REPORT_ROUTE.fullmatch(path)
        if report and write:
            membership(connection, circle_id, user["id"], admin=True)
            tasks.writable(circle)
            return moderation.resolve_report(connection, circle_id, int(report[1]), user, data, now)
        if path == "/members" and not write:
            membership(connection, circle_id, user["id"], admin=True)
            rows = connection.execute(
                "SELECT m.user_id,u.name,m.role FROM members m JOIN users u ON u.id=m.user_id WHERE m.circle_id=? AND m.active=1 ORDER BY m.user_id",
                (circle_id,))
            return {"members": [dict(row) for row in rows]}
        promote = PROMOTE_ROUTE.fullmatch(path)
        if promote and write:
            membership(connection, circle_id, user["id"], admin=True)
            member_id = int(promote[1])
            member = membership(connection, circle_id, member_id)
            if member["role"] != "admin":
                connection.execute("UPDATE members SET role='admin' WHERE circle_id=? AND user_id=?", (circle_id, member_id))
                tasks.event(connection, circle_id, user["id"], "admin_granted", now)
            return {"ok": True}
        match = TASK_ROUTE.fullmatch(path)
        ensure(match, 404, "not_found", "没有找到这个入口。")
        task = tasks.task_row(connection, circle_id, int(match[1]))
        action = match[2]
        if action is None and not write:
            result = {"task": tasks.view(connection, task, user, now), "my_report": moderation.own_report(connection, task, user),
                      "thanks": cards.view_thanks(connection, task, user)}
            if circle["role"] == "admin" and task["state"] not in ("draft", "removed"):
                result["pilot"] = {key: task[key] for key in ("publish_source", "claim_source", "in_event", "host_minutes")}
            return result
        ensure(write and action is not None, 404, "not_found", "没有找到这个入口。")
        reward = tasks.bounty(connection, task["id"])
        previous_version = task["version"]
        if action in ("admin_release", "admin_close", "admin_remove"):
            membership(connection, circle_id, user["id"], admin=True)
            tasks.writable(circle)
            ensure(not reward or task["state"] not in tasks.ACTIVE, 409, "bounty_locked",
                   "悬赏仍在托管中，请由任务双方按悬赏规则处理。")
            task = moderation.process(connection, action.removeprefix("admin_"), task, user, data, now)
            return {"task": tasks.view(connection, task, user, now)}
        if action == "pilot_record":
            membership(connection, circle_id, user["id"], admin=True)
            tasks.writable(circle)
            ensure(task["state"] not in ("draft", "removed"), 404, "not_found", "这件小事没有可调整的试点记录。")
            if insights.record(connection, task, data):
                tasks.event(connection, circle_id, user["id"], "pilot_recorded", now, task_id=task["id"])
            return {"ok": True}
        if action == "withdraw_thanks":
            return {"thanks": cards.withdraw_thanks(connection, task, user, now)}
        tasks.writable(circle)
        if reward and action in ("edit", "claim", "submit", "confirm", "revise", "abandon", "reopen", "cancel", "settle_reward"):
            self.require_rewards(user)
            ensure(action != "revise", 409, "bounty_locked", "悬赏任务提交后进入确认和结算。")
        if action == "edit":
            reward = self.reward_amount(user, data, reward)
            task = tasks.edit(connection, task, circle, user, data, now, reward)
        elif action == "claim":
            task = tasks.claim(connection, task, user, data, now)
        elif action == "submit":
            task = tasks.submit(connection, task, user, data, now)
        elif action == "confirm":
            task = tasks.confirm(connection, task, user, data, now)
        elif action == "settle_reward":
            ensure(reward, 409, "wrong_state", "这件任务没有演示悬赏。")
            task = tasks.settle_reward(connection, task, user, data, now)
        elif action == "revise":
            task = tasks.revise(connection, task, user, data, now)
        elif action == "abandon":
            task = tasks.abandon(connection, task, user, data, now)
        elif action == "reopen":
            task = tasks.reopen(connection, task, circle, user, data, now)
        elif action == "cancel":
            task = tasks.cancel(connection, task, user, data, now)
        elif action == "report":
            return {"report": moderation.report(connection, task, user, data, now)}
        elif action == "thank":
            return {"thanks": cards.thank(connection, task, user, data, now)}
        else:
            ensure(False, 404, "not_found", "没有找到这个操作。")
        if reward and task["state"] != "draft" and task["version"] != previous_version:
            self.server.rewards.validate(connection)
        return {"task": tasks.view(connection, task, user, now)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    serve = commands.add_parser("serve", help="Run the local pilot service")
    serve.add_argument("--port", type=int, default=8002)
    serve.add_argument("--demo", action="store_true")
    serve.add_argument("--db", type=Path)
    ledger = serve.add_mutually_exclusive_group()
    ledger.add_argument("--favor-board-port", type=int, default=8000, help="Port of the read-only legacy board")
    ledger.add_argument("--with-favor-board", action="store_true", help="Enable integrated demo rewards with Titanoboa")
    admin = commands.add_parser("admin", help="Create a private circle and its first administrator")
    admin.add_argument("--db", type=Path, default=ROOT / ".pilot" / "pilot.sqlite3")
    admin.add_argument("--circle", required=True)
    admin.add_argument("--username", required=True)
    admin.add_argument("--utc-offset", type=int, default=480, help="Minutes east of UTC")
    purge = commands.add_parser("purge", help="Remove due private originals from completed pilots")
    purge.add_argument("--db", type=Path, default=ROOT / ".pilot" / "pilot.sqlite3")
    args = parser.parse_args()
    if args.command == "purge":
        print(f"已按清理期限处理 {insights.purge_due(Store(args.db))} 个圈子。")
        return
    if args.command == "admin":
        password = getpass.getpass("管理员口令（至少 12 字符）：")
        if password != getpass.getpass("再次输入口令："):
            parser.error("两次口令不一致。")
        store = Store(args.db)
        try:
            with store.connection(write=True) as connection:
                identifier = create_circle(connection, args.username, password, args.circle, args.utc_offset)
        except Problem as error:
            parser.error(error.message)
        print(f"已创建私密圈子 #{identifier}。")
        return
    if not 1 <= args.favor_board_port <= 65535:
        parser.error("--favor-board-port must be between 1 and 65535")
    rewards = None
    if args.with_favor_board:
        if not args.demo:
            parser.error("--with-favor-board requires --demo")
        try:
            from .rewards import Rewards
        except ModuleNotFoundError as error:
            if error.name != "boa":
                raise
            parser.error("--with-favor-board requires Titanoboa and Vyper. See README.md.")
        rewards = Rewards()
    path = args.db or ROOT / ".pilot" / ("demo.sqlite3" if args.demo else "pilot.sqlite3")
    store = Store(path, demo=args.demo)
    if args.demo:
        store.seed()
        tasks.seed_example(store)
    insights.purge_due(store)
    with PilotServer(args.port, store, args.favor_board_port, rewards) as server:
        print(f"Curious Commons V0.3 · http://127.0.0.1:{server.server_port}/", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
