"""Aggregate pilot observations and remove due private originals."""

from statistics import median

from . import tasks
from .store import DAY, ensure, integer


# A running service gets a full day of scheduling margin before the 30-day retention limit.
PURGE_AFTER = 29 * DAY


def record(connection, task, data):
    minutes = integer(data.get("host_minutes"), "主持人投入分钟数", 0, 1440)
    in_event = data.get("in_event", bool(task["in_event"]))
    ensure(type(in_event) is bool, 400, "invalid_event", "请检查组织活动选项。")
    source = data.get("publish_source", task["publish_source"])
    claimed_source = data.get("claim_source", task["claim_source"])
    ensure(source in ("self", "host", "demo") and claimed_source in (None, "self", "host", "demo"),
           400, "invalid_source", "请选择有效的任务来源。")
    # Synthetic identities cannot be promoted to pilot evidence by editing a card.
    if task["publish_source"] == "demo":
        source = "demo"
    if task["claim_source"] == "demo":
        claimed_source = "demo"
    updates = dict(host_minutes=minutes, in_event=int(in_event), publish_source=source, claim_source=claimed_source)
    if all(task[key] == value for key, value in updates.items()):
        return False
    tasks.update_task(connection, task, **updates)
    return True


def group(row):
    sources = (row["publish_source"], row["claim_source"])
    if "demo" in sources or row["released_source_rank"] == 2:
        return "demo"
    return "host" if "host" in sources or row["released_source_rank"] == 1 else "natural"


def summary(connection, circle_id):
    rows = list(connection.execute(
        """SELECT t.id,t.author_id,t.helper_id,t.state,t.publish_source,t.claim_source,t.in_event,t.host_minutes,
                  p.id published_id,p.occurred_at published_at,e.id completed_id,
                  (SELECT min(occurred_at) FROM events WHERE task_id=t.id AND kind='claimed') first_claim,
                  (SELECT max(CASE reason_code WHEN 'demo' THEN 2 WHEN 'host' THEN 1 ELSE 0 END)
                   FROM events WHERE task_id=t.id AND kind='claim_source_released') released_source_rank
           FROM tasks t JOIN events p ON p.task_id=t.id AND p.kind='published'
           LEFT JOIN events e ON e.task_id=t.id AND e.kind='completed'
           WHERE t.circle_id=? ORDER BY p.id""", (circle_id,)))
    buckets = {kind: {"requests": 0, "completed": 0, "role_changes": 0, "first_claim_seconds": None}
               for kind in ("natural", "host")}
    times = {key: [] for key in buckets}
    completed = []
    demo_excluded = 0
    activity = {"organized": 0, "outside": 0}
    host_minutes = 0
    for row in rows:
        kind = group(row)
        if kind == "demo":
            demo_excluded += 1
            continue
        bucket = buckets[kind]
        bucket["requests"] += 1
        host_minutes += row["host_minutes"]
        activity["organized" if row["in_event"] else "outside"] += 1
        if row["first_claim"] is not None:
            times[kind].append(max(0, row["first_claim"] - row["published_at"]))
        if row["state"] == "completed" and row["completed_id"] is not None:
            bucket["completed"] += 1
            completed.append(row)
    for key, values in times.items():
        if values:
            buckets[key]["first_claim_seconds"] = median(values)

    # One conversion per follow-up request. The earlier completed helper now asks a different member.
    earlier = sorted(completed, key=lambda row: row["completed_id"])
    history = {}
    index = 0
    for later in completed:
        while index < len(earlier) and earlier[index]["completed_id"] < later["published_id"]:
            row = earlier[index]
            history.setdefault(row["helper_id"], {})[row["author_id"]] = row
            index += 1
        choices = history.get(later["author_id"], {})
        prior = max((row for author, row in choices.items() if author != later["helper_id"]),
                    key=lambda row: row["completed_id"], default=None)
        if prior is not None:
            kind = "natural" if group(prior) == group(later) == "natural" else "host"
            buckets[kind]["role_changes"] += 1

    return {**buckets, "demo_excluded": demo_excluded, "activity": activity, "host_minutes": host_minutes}


def end_trial(connection, circle, user, now):
    if circle["ended_at"] is None:
        connection.execute("UPDATE circles SET ended_at=? WHERE id=?", (now, circle["id"]))
        tasks.event(connection, circle["id"], user["id"], "trial_ended", now)


def purge_due(store):
    now = store.clock()
    with store.connection(write=True) as connection:
        circles = connection.execute(
            """SELECT id FROM circles WHERE ended_at <= ? AND NOT EXISTS
               (SELECT 1 FROM app_settings WHERE name='purged:' || circles.id)""", (now - PURGE_AFTER,)).fetchall()
        for circle in circles:
            identifier = circle["id"]
            task_ids = "SELECT id FROM tasks WHERE circle_id=?"
            connection.execute(f"DELETE FROM deliveries WHERE task_id IN ({task_ids})", (identifier,))
            connection.execute("UPDATE tasks SET private_link='',revision_reason='' WHERE circle_id=?", (identifier,))
            connection.execute(f"UPDATE reports SET note='' WHERE task_id IN ({task_ids})", (identifier,))
            connection.execute(f"UPDATE thanks SET body='',withdrawn_at=COALESCE(withdrawn_at,?) WHERE task_id IN ({task_ids})",
                               (now, identifier))
            connection.execute("DELETE FROM moderation_notes WHERE event_id IN (SELECT id FROM events WHERE circle_id=?)",
                               (identifier,))
            connection.execute("INSERT INTO app_settings VALUES (?,?)", (f"purged:{identifier}", str(now)))
            tasks.event(connection, identifier, None, "private_content_purged", now)
        return len(circles)
