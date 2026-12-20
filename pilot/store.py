"""Database boundaries and circle identity for the loopback pilot."""

import hashlib
import hmac
import re
import secrets
import sqlite3
import time
from contextlib import closing, contextmanager
from pathlib import Path


DAY = 86400
SESSION_TTL = DAY
USERNAME = re.compile(r"[a-z0-9_.-]{3,32}")
TOKEN = re.compile(r"[A-Za-z0-9_-]{43}")


class Problem(Exception):
    def __init__(self, status, code, message):
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


def ensure(condition, status, code, message):
    if not condition:
        raise Problem(status, code, message)


def text(value, label, limit, required=False):
    ensure(isinstance(value, str), 400, "invalid_text", f"请检查{label}。")
    value = value.strip()
    try:
        value.encode("utf-8")
    except UnicodeEncodeError:
        raise Problem(400, "invalid_text", f"{label}包含无效字符。") from None
    ensure(len(value) <= limit and (value or not required), 400, "invalid_text",
           f"{label}需要填写，且最多 {limit} 字。" if required else f"{label}最多 {limit} 字。")
    return value


def integer(value, label, minimum, maximum):
    ensure(type(value) is int and minimum <= value <= maximum, 400, "invalid_number", f"请检查{label}。")
    return value


def digest(token):
    return hashlib.sha256(token.encode("ascii")).hexdigest()


def valid_token(token):
    return isinstance(token, str) and TOKEN.fullmatch(token) is not None


def password_hash(password, salt=None):
    # Store the per-account salt. Passwords and raw invitation/session tokens stay out of the DB.
    if salt is None:
        salt = secrets.token_bytes(16)
    result = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=2**15, r=8, p=3, maxmem=64 * 1024**2)
    return f"{salt.hex()}:{result.hex()}"


def credentials(data):
    username = text(data.get("username"), "账号", 32, True).lower()
    password = data.get("password")
    ensure(USERNAME.fullmatch(username), 400, "invalid_username", "账号需用 3–32 位字母、数字、点、下划线或连字符。")
    ensure(isinstance(password, str) and 12 <= len(password) <= 128, 400, "invalid_password", "请输入 12–128 字符的口令。")
    try:
        password.encode("utf-8")
    except UnicodeEncodeError:
        raise Problem(400, "invalid_password", "口令包含无效字符。") from None
    return username, password


class Store:
    def __init__(self, path, demo=False, clock=None):
        self.path = Path(path).resolve()
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.demo = demo
        self.clock = clock or (lambda: int(time.time()))
        mode = "demo" if demo else "pilot"
        with closing(sqlite3.connect(self.path, timeout=5, isolation_level=None)) as connection:
            connection.execute("PRAGMA journal_mode = WAL")
        with self.connection(write=True) as connection:
            # A pilot database must never acquire the demo login path or synthetic identities.
            connection.execute("CREATE TABLE IF NOT EXISTS app_settings (name TEXT PRIMARY KEY, value TEXT NOT NULL)")
            connection.execute("INSERT OR IGNORE INTO app_settings VALUES ('mode', ?)", (mode,))
            configured = connection.execute("SELECT value FROM app_settings WHERE name = 'mode'").fetchone()[0]
            if configured != mode:
                raise ValueError("Demo and pilot databases must be separate.")
        schema = Path(__file__).with_name("schema.sql").read_text(encoding="utf-8")
        with self.connection() as connection:
            connection.executescript(f"BEGIN IMMEDIATE;\n{schema}\nCOMMIT;")

    @contextmanager
    def connection(self, write=False):
        connection = sqlite3.connect(self.path, timeout=5, isolation_level=None)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys = ON")
        connection.execute("PRAGMA secure_delete = ON")
        connection.execute("BEGIN IMMEDIATE" if write else "BEGIN")
        try:
            yield connection
        except BaseException:
            connection.rollback()
            raise
        else:
            connection.commit()
        finally:
            connection.close()

    def seed(self):
        ensure(self.demo, 403, "demo_only", "此操作仅用于演示。")
        with self.connection(write=True) as connection:
            if connection.execute("SELECT 1 FROM circles LIMIT 1").fetchone():
                return
            circle = connection.execute("INSERT INTO circles(name, utc_offset) VALUES ('好奇公社 · 演示圈', 480)").lastrowid
            for role, name in (("a", "小乔"), ("b", "阿林"), ("c", "阿周")):
                user = connection.execute("INSERT INTO users(username, name, demo) VALUES (?, ?, 1)",
                                          (f"demo-{role}", name)).lastrowid
                connection.execute("INSERT INTO members VALUES (?, ?, ?, 1)",
                                   (circle, user, "admin" if role == "a" else "member"))


def membership(connection, circle_id, user_id, admin=False):
    row = connection.execute(
        """SELECT c.*, m.role FROM members m JOIN circles c ON c.id = m.circle_id
           WHERE c.id = ? AND m.user_id = ? AND m.active = 1""", (circle_id, user_id)).fetchone()
    ensure(row is not None, 403, "circle_access", "你目前没有这个圈子的访问权限。")
    ensure(not admin or row["role"] == "admin", 403, "admin_only", "此操作需要圈子管理员处理。")
    return row


def active_member(connection, circle_id, user_id):
    return connection.execute("SELECT 1 FROM members WHERE circle_id = ? AND user_id = ? AND active = 1",
                              (circle_id, user_id)).fetchone() is not None


def circle_summary(circle):
    return {key: circle[key] for key in ("id", "name", "utc_offset", "role", "ended_at")}


def viewer(connection, user):
    if user is None:
        return {"user": None, "circles": []}
    circles = connection.execute(
        """SELECT c.*, m.role FROM members m JOIN circles c ON c.id = m.circle_id
           WHERE m.user_id = ? AND m.active = 1 ORDER BY c.id""", (user["id"],))
    return {"user": {"id": user["id"], "name": user["name"], "demo": bool(user["demo"])},
            "circles": [circle_summary(circle) for circle in circles]}


def session_user(connection, token, now):
    if not valid_token(token):
        return None
    return connection.execute(
        """SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
           WHERE s.digest = ? AND s.expires > ?""", (digest(token), now)).fetchone()


def start_session(connection, user_id, old_token, now):
    end_session(connection, old_token)
    connection.execute("DELETE FROM sessions WHERE expires <= ?", (now,))
    token = secrets.token_urlsafe(32)
    connection.execute("INSERT INTO sessions VALUES (?, ?, ?)", (digest(token), user_id, now + SESSION_TTL))
    return token


def end_session(connection, token):
    if valid_token(token):
        connection.execute("DELETE FROM sessions WHERE digest = ?", (digest(token),))


def login(connection, data):
    username, password = credentials(data)
    user = connection.execute("SELECT * FROM users WHERE username = ?", (username,)).fetchone()
    stored = user["password"] if user is not None else None
    salt = bytes.fromhex(stored.split(":", 1)[0]) if stored else bytes(16)
    candidate = password_hash(password, salt)
    ensure(stored and hmac.compare_digest(stored, candidate), 401, "credentials", "账号或口令不正确。")
    return user


def create_circle(connection, username, password, name, utc_offset):
    username, password = credentials({"username": username, "password": password})
    name = text(name, "圈子名称", 60, True)
    utc_offset = integer(utc_offset, "社区时区", -720, 840)
    user = connection.execute("SELECT * FROM users WHERE username = ?", (username,)).fetchone()
    if user is None:
        user_id = connection.execute("INSERT INTO users(username,name,password) VALUES (?,?,?)",
                                     (username, username, password_hash(password))).lastrowid
    else:
        user_id = login(connection, {"username": username, "password": password})["id"]
    circle_id = connection.execute("INSERT INTO circles(name,utc_offset) VALUES (?,?)", (name, utc_offset)).lastrowid
    connection.execute("INSERT INTO members VALUES (?, ?, 'admin', 1)", (circle_id, user_id))
    return circle_id


def issue_invite(connection, circle_id, data, now):
    uses = integer(data.get("uses", 1), "可使用次数", 1, 8)
    days = integer(data.get("days", 7), "有效天数", 1, 14)
    token = secrets.token_urlsafe(32)
    expires = now + days * DAY
    identifier = connection.execute(
        "INSERT INTO invitations(circle_id,digest,expires,remaining,created_at) VALUES (?,?,?,?,?)",
        (circle_id, digest(token), expires, uses, now)).lastrowid
    return {"id": identifier, "token": token, "expires": expires, "remaining": uses}


def invitation_list(connection, circle_id):
    return [dict(row) for row in connection.execute(
        "SELECT id, expires, remaining, revoked, created_at FROM invitations WHERE circle_id = ? ORDER BY id DESC",
        (circle_id,))]


def revoke_invite(connection, circle_id, identifier):
    changed = connection.execute("UPDATE invitations SET revoked = 1 WHERE circle_id = ? AND id = ? AND revoked = 0",
                                 (circle_id, identifier)).rowcount
    if not changed:
        ensure(connection.execute("SELECT 1 FROM invitations WHERE circle_id = ? AND id = ?",
                                  (circle_id, identifier)).fetchone(), 404, "not_found", "没有找到这条邀请。")
    return bool(changed)


def available_invite(connection, token, now):
    message = "邀请无效、已撤销、已过期或已用完，请向管理员索取新邀请。"
    ensure(valid_token(token), 400, "invalid_invite", message)
    invite = connection.execute(
        """SELECT i.* FROM invitations i JOIN circles c ON c.id = i.circle_id
           WHERE i.digest = ? AND i.expires > ? AND i.remaining > 0 AND i.revoked = 0 AND c.ended_at IS NULL""",
        (digest(token), now)).fetchone()
    ensure(invite is not None, 400, "invalid_invite", message)
    return invite


def redeem_invite(connection, user, data, now):
    invite = available_invite(connection, data.get("token"), now)
    if user is None:
        username, password = credentials(data)
        name = text(data.get("name"), "圈内昵称", 32, True)
        used = connection.execute("SELECT 1 FROM users WHERE username = ?", (username,)).fetchone()
        ensure(not used, 409, "account_exists", "该账号已存在，请先登录再使用邀请。")
        user_id = connection.execute("INSERT INTO users(username,name,password) VALUES (?,?,?)",
                                     (username, name, password_hash(password))).lastrowid
        user = connection.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
    existing = connection.execute("SELECT active FROM members WHERE circle_id = ? AND user_id = ?",
                                  (invite["circle_id"], user["id"])).fetchone()
    joined = existing is None or not existing["active"]
    if joined:
        connection.execute(
            """INSERT INTO members VALUES (?, ?, 'member', 1)
               ON CONFLICT(circle_id,user_id) DO UPDATE SET role = 'member', active = 1""",
            (invite["circle_id"], user["id"]))
        connection.execute("UPDATE invitations SET remaining = remaining - 1 WHERE id = ?", (invite["id"],))
    return user, invite["circle_id"], joined


def leave_circle(connection, circle, user_id):
    if circle["role"] == "admin":
        admins = connection.execute(
            "SELECT count(*) FROM members WHERE circle_id = ? AND role = 'admin' AND active = 1",
            (circle["id"],)).fetchone()[0]
        ensure(admins > 1, 409, "last_admin", "请先在管理队列交接管理员角色。")
    connection.execute("UPDATE members SET active = 0 WHERE circle_id = ? AND user_id = ?",
                       (circle["id"], user_id))
