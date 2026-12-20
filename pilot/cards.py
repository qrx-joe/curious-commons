"""Optional supply signals and private thanks for a completed task."""

from . import tasks
from .store import DAY, ensure, integer, text


def list_offers(connection, circle, category, now):
    ensure(category is None or category in tasks.CATEGORIES, 400, "invalid_category", "请选择有效的分类。")
    if circle["ended_at"] is not None:
        return []
    rows = connection.execute(
        """SELECT o.category,o.direction,o.boundary,o.expires,u.name
           FROM offers o JOIN users u ON u.id=o.user_id
                        JOIN members m ON m.circle_id=o.circle_id AND m.user_id=o.user_id
           WHERE o.circle_id=? AND m.active=1 AND o.state='active' AND o.expires > ?
             AND (? IS NULL OR o.category=?) ORDER BY o.expires,o.user_id""",
        (circle["id"], now, category, category))
    return [dict(row) for row in rows]


def own_offer(connection, circle, user):
    row = connection.execute("SELECT category,direction,boundary,expires,state FROM offers WHERE circle_id=? AND user_id=?",
                             (circle["id"], user["id"])).fetchone()
    return dict(row) if row else None


def save_offer(connection, circle, user, data, now):
    tasks.writable(circle)
    category = data.get("category")
    ensure(category in tasks.CATEGORIES, 400, "invalid_category", "请选择能帮忙的分类。")
    direction = text(data.get("direction", ""), "帮忙方向", 120, True)
    boundary = text(data.get("boundary", ""), "能帮到的边界", 240, True)
    days = integer(data.get("days", 7), "有效天数", 1, 366)
    key = data.get("request_key")
    ensure(key is None or (isinstance(key, str) and tasks.KEY.fullmatch(key)),
           400, "request_key", "提交编号有误，请重新保存。")
    connection.execute(
        """INSERT INTO offers VALUES (?,?,?,?,?,?,'active',?) ON CONFLICT(circle_id,user_id) DO UPDATE SET
           category=excluded.category,direction=excluded.direction,boundary=excluded.boundary,
           expires=excluded.expires,state='active',request_key=excluded.request_key
           WHERE excluded.request_key IS NULL OR offers.request_key IS NOT excluded.request_key""",
        (circle["id"], user["id"], category, direction, boundary, now + days * DAY, key))
    return own_offer(connection, circle, user)


def offer_status(connection, circle, user, data):
    state = data.get("state")
    ensure(state in ("paused", "withdrawn"), 400, "invalid_offer_state", "请选择暂停或撤下。")
    connection.execute("UPDATE offers SET state=? WHERE circle_id=? AND user_id=?", (state, circle["id"], user["id"]))
    return own_offer(connection, circle, user)


def view_thanks(connection, task, user):
    if task["state"] != "completed" or user["id"] not in (task["author_id"], task["helper_id"]):
        return None
    row = connection.execute("SELECT body,created_at,withdrawn_at FROM thanks WHERE task_id=?", (task["id"],)).fetchone()
    if row is None or (row["withdrawn_at"] is not None and user["id"] != task["author_id"]):
        return None
    return dict(row)


def thank(connection, task, user, data, now):
    tasks.own_task(task, user)
    ensure(task["state"] == "completed", 409, "not_completed", "确认完成后可以发一张谢谢卡。")
    body = text(data.get("body", ""), "感谢", 240) or "谢谢你搭把手。"
    inserted = connection.execute("INSERT OR IGNORE INTO thanks(task_id,helper_id,body,created_at) VALUES (?,?,?,?)",
                                  (task["id"], task["helper_id"], body, now)).rowcount
    if inserted:
        tasks.event(connection, task["circle_id"], user["id"], "thanked", now, task_id=task["id"])
    return view_thanks(connection, task, user)


def withdraw_thanks(connection, task, user, now):
    tasks.own_task(task, user)
    changed = connection.execute("UPDATE thanks SET withdrawn_at=?, body='' WHERE task_id=? AND withdrawn_at IS NULL",
                                 (now, task["id"])).rowcount
    if changed:
        tasks.event(connection, task["circle_id"], user["id"], "thanks_withdrawn", now, task_id=task["id"])
    return view_thanks(connection, task, user)
