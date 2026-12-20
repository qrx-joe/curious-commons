"""Private reports, exception queues, and bounded administrator actions."""

from . import tasks
from .store import DAY, active_member, ensure, text


REPORT_KINDS = ("privacy", "scope", "missed", "other")


def flags(connection, task, now):
    state = task["state"]
    if state not in tasks.ACTIVE:
        return []
    reasons = []
    if state == "open" and task["deadline"] <= now:
        reasons.append("open_expired")
    if state in ("claimed", "revision") and task["due"] <= now:
        reasons.append("delivery_expired")
    if state == "pending" and task["pending_since"] <= now - 2 * DAY:
        reasons.append("confirmation_expired")
    if not active_member(connection, task["circle_id"], task["author_id"]):
        reasons.append("author_left")
    if task["helper_id"] and not active_member(connection, task["circle_id"], task["helper_id"]):
        reasons.append("helper_left_circle")
    return reasons


def report(connection, task, user, data, now):
    ensure(task["state"] not in ("draft", "removed"), 404, "not_found", "没有找到可以举报的事项。")
    kind = data.get("kind")
    ensure(kind in REPORT_KINDS, 400, "invalid_report", "请选择举报类型。")
    note = text(data.get("note", ""), "举报说明", 600, True)
    row = connection.execute("SELECT id FROM reports WHERE task_id = ? AND reporter_id = ?",
                             (task["id"], user["id"])).fetchone()
    if row:
        return {"id": row["id"]}
    report_id = connection.execute(
        "INSERT INTO reports(task_id,reporter_id,kind,note,created_at) VALUES (?,?,?,?,?)",
        (task["id"], user["id"], kind, note, now)).lastrowid
    tasks.event(connection, task["circle_id"], user["id"], "reported", now, task_id=task["id"], reason=kind)
    return {"id": report_id}


def own_report(connection, task, user):
    row = connection.execute("SELECT id,kind,note,created_at,resolved_at FROM reports WHERE task_id = ? AND reporter_id = ?",
                             (task["id"], user["id"])).fetchone()
    return dict(row) if row else None


def my_reports(connection, circle_id, user):
    rows = connection.execute(
        """SELECT r.task_id, r.kind, r.created_at, r.resolved_at,
                  CASE WHEN t.state = 'removed' THEN '已下架的请求' ELSE t.title END AS title
           FROM reports r JOIN tasks t ON t.id = r.task_id
           WHERE t.circle_id = ? AND r.reporter_id = ? ORDER BY r.created_at DESC, r.id DESC""", (circle_id, user["id"]))
    return [dict(row) for row in rows]


def queue(connection, circle_id, now):
    candidates = connection.execute(
        "SELECT * FROM tasks WHERE circle_id = ? AND state IN ('open','claimed','pending','revision','reopen') ORDER BY deadline,id",
        (circle_id,))
    cases = []
    for task in candidates:
        reasons = flags(connection, task, now)
        if reasons:
            cases.append({"id": task["id"], "title": task["title"], "state": task["state"], "reasons": reasons,
                          "deadline": task["deadline"], "due": task["due"], "pending_since": task["pending_since"],
                          "bounty": bool(tasks.bounty(connection, task["id"]))})
    reports = connection.execute(
        """SELECT r.id, r.task_id, r.kind, r.note, r.created_at, t.state,
                  EXISTS(SELECT 1 FROM demo_bounties b WHERE b.task_id = t.id) AS bounty,
                  CASE WHEN t.state = 'removed' THEN '已下架的请求' ELSE t.title END AS title
           FROM reports r JOIN tasks t ON t.id = r.task_id
           WHERE t.circle_id = ? AND r.resolved_at IS NULL ORDER BY r.created_at, r.id""", (circle_id,))
    return {"cases": cases, "reports": [dict(row) for row in reports]}


def log_case(connection, task, user, now, kind, before, after, reason_code, note):
    event_id = tasks.event(connection, task["circle_id"], user["id"], kind, now, task_id=task["id"],
                           before=before, after=after, reason=reason_code)
    connection.execute("INSERT INTO moderation_notes VALUES (?,?)", (event_id, note))


def process(connection, action, task, user, data, now):
    note = text(data.get("reason", ""), "处理原因", 600, True)
    before = task["state"]
    if action == "release":
        reasons = flags(connection, task, now)
        ensure(before in ("claimed", "revision") and any(item in reasons for item in ("delivery_expired", "helper_left_circle")),
               409, "not_overdue", "交付还在有效期内，且帮手仍在圈子中。")
        after = tasks.release_claim(connection, task, user, now)
        kind = "admin_released"
    elif action == "close":
        ensure(before in tasks.ACTIVE, 409, "wrong_state", "任务已经结束。")
        after = tasks.update_task(connection, task, state="closed", due=None, pending_since=None)
        kind = "admin_closed_unconfirmed"
    else:
        ensure(action == "remove" and before not in ("draft", "removed"), 409, "wrong_state", "无法下架这件事项。")
        after = tasks.update_task(connection, task, state="removed", due=None, pending_since=None)
        connection.execute("UPDATE reports SET resolved_at = ? WHERE task_id = ? AND resolved_at IS NULL", (now, task["id"]))
        kind = "admin_removed"
    log_case(connection, task, user, now, kind, before, after["state"], action, note)
    return after


def resolve_report(connection, circle_id, report_id, user, data, now):
    note = text(data.get("reason", ""), "处理原因", 600, True)
    row = connection.execute(
        """SELECT r.task_id, r.resolved_at FROM reports r JOIN tasks t ON r.task_id = t.id
           WHERE r.id = ? AND t.circle_id = ?""", (report_id, circle_id)).fetchone()
    ensure(row is not None, 404, "not_found", "没有找到这条举报。")
    if row["resolved_at"] is None:
        task = tasks.task_row(connection, circle_id, row["task_id"])
        connection.execute("UPDATE reports SET resolved_at = ? WHERE id = ?", (now, report_id))
        log_case(connection, task, user, now, "report_resolved", task["state"], task["state"], "resolved", note)
    return {"ok": True}


def context(connection, task, now):
    reported = connection.execute("SELECT 1 FROM reports WHERE task_id = ? AND resolved_at IS NULL", (task["id"],)).fetchone()
    ensure(reported or flags(connection, task, now), 404, "not_in_queue", "这件小事当前不在处理队列。")
    deliveries = connection.execute("SELECT id,body,link,created_at FROM deliveries WHERE task_id = ? ORDER BY id", (task["id"],))
    return {"deliveries": [dict(row) for row in deliveries]}


def audit(connection, circle_id):
    rows = connection.execute(
        """SELECT e.id,e.task_id,e.kind,e.before_state,e.after_state,e.reason_code,e.occurred_at,
                  CASE WHEN m.active = 1 THEN 'M' || m.user_id ELSE NULL END AS actor
           FROM events e LEFT JOIN members m ON m.circle_id = e.circle_id AND m.user_id = e.actor_id
           WHERE e.circle_id = ? AND e.kind <> 'draft_saved' ORDER BY e.id DESC LIMIT 200""",
        (circle_id,))
    return {"events": [dict(row) for row in rows]}
