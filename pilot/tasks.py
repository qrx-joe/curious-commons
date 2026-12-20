"""Circle-scoped task rules. Call mutations in a Store write transaction."""

import re
from datetime import datetime, timedelta, timezone
from urllib.parse import urlsplit

from .store import DAY, active_member, ensure, text


CATEGORIES = ("playtest", "proofread", "pitch", "other")
KEY = re.compile(r"[0-9a-f]{32}")
LOCAL_TIME = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}")
ACTIVE = ("open", "claimed", "pending", "revision", "reopen")


def deadline(value, circle):
    if value is None or value == "":
        return None
    ensure(isinstance(value, str) and LOCAL_TIME.fullmatch(value), 400, "invalid_deadline", "请按圈子时区填写截止时间。")
    try:
        local = datetime.fromisoformat(value)
        offset = timezone(timedelta(minutes=circle["utc_offset"]))
        return int(local.replace(tzinfo=offset).timestamp())
    except (ValueError, OverflowError, OSError):
        ensure(False, 400, "invalid_deadline", "截止时间无效。")


def link(value):
    value = text(value, "链接", 1000)
    if not value:
        return ""
    try:
        parsed = urlsplit(value)
        valid = parsed.scheme in ("https", "http") and parsed.hostname and not parsed.username and not parsed.password
    except ValueError:
        valid = False
    ensure(valid and not any(character.isspace() or ord(character) < 32 for character in value),
           400, "invalid_link", "只接受不含登录凭据的 HTTP 或 HTTPS 链接。")
    return value


def source(data, user, key="source"):
    value = data.get(key, "self")
    ensure(value in ("self", "host", "demo"), 400, "invalid_source", "请选择发布或领取来源。")
    return "demo" if user["demo"] else value


def fields(data, circle, user):
    minutes = data.get("minutes")
    category = data.get("category", "other")
    in_event = data.get("in_event", False)
    ensure(minutes is None or (type(minutes) is int and minutes in (10, 15, 20)),
           400, "invalid_minutes", "预计耗时请选择 10、15 或 20 分钟。")
    ensure(category in CATEGORIES, 400, "invalid_category", "请选择任务分类。")
    ensure(type(in_event) is bool, 400, "invalid_event", "请检查组织活动选项。")
    return {
        "title": text(data.get("title", ""), "标题", 120),
        "outcome": text(data.get("outcome", ""), "期待结果", 480),
        "criteria": text(data.get("criteria", ""), "验收方式", 480),
        "minutes": minutes, "category": category,
        "private_link": link(data.get("private_link", "")),
        "deadline": deadline(data.get("deadline"), circle),
        "publish_source": source(data, user), "in_event": int(in_event),
    }


def check_publish(data, now):
    ensure(all(data[key] for key in ("title", "outcome", "criteria", "minutes")),
           400, "incomplete_task", "请填写标题、期待结果、验收方式和预计耗时。")
    ensure(data["deadline"] is not None and data["deadline"] > now,
           400, "invalid_deadline", "请选择未来的截止时间。")


def task_row(connection, circle_id, task_id):
    task = connection.execute("SELECT * FROM tasks WHERE id = ? AND circle_id = ?", (task_id, circle_id)).fetchone()
    ensure(task is not None, 404, "not_found", "没有找到这件小事。")
    return task


def event(connection, circle_id, actor_id, kind, now, *, task_id=None, before=None, after=None, reason=None):
    # Only state and reason codes belong in a shared audit event. Never attach submitted text.
    return connection.execute(
        """INSERT INTO events(circle_id,task_id,actor_id,kind,before_state,after_state,reason_code,occurred_at)
           VALUES (?,?,?,?,?,?,?,?)""", (circle_id, task_id, actor_id, kind, before, after, reason, now)).lastrowid


def update_task(connection, task, **updates):
    # Keys come from the fixed field parser or internal transition rules, not request keys.
    assignments = ",".join(f"{key} = ?" for key in updates)
    connection.execute(f"UPDATE tasks SET {assignments}, version = version + 1 WHERE id = ?",
                       (*updates.values(), task["id"]))
    return task_row(connection, task["circle_id"], task["id"])


def move(connection, task, user, now, kind, state, *, reason=None, **updates):
    after = update_task(connection, task, state=state, **updates)
    event(connection, task["circle_id"], user["id"], kind, now, task_id=task["id"], before=task["state"], after=state, reason=reason)
    return after


def writable(circle):
    ensure(circle["ended_at"] is None, 409, "circle_ended", "这个圈子的试点已结束。")


def bounty(connection, task_id):
    row = connection.execute("SELECT reward FROM demo_bounties WHERE task_id = ?", (task_id,)).fetchone()
    return row["reward"] if row else 0


def set_bounty(connection, task_id, reward):
    if reward:
        connection.execute("""INSERT INTO demo_bounties VALUES (?,?)
                              ON CONFLICT(task_id) DO UPDATE SET reward=excluded.reward""", (task_id, reward))
    else:
        connection.execute("DELETE FROM demo_bounties WHERE task_id = ?", (task_id,))


def create(connection, circle, user, data, now, reward=0):
    writable(circle)
    key = data.get("request_key")
    ensure(isinstance(key, str) and KEY.fullmatch(key), 400, "request_key", "缺少提交编号，请刷新后再试。")
    existing = connection.execute(
        "SELECT * FROM tasks WHERE circle_id = ? AND author_id = ? AND request_key = ?",
        (circle["id"], user["id"], key)).fetchone()
    if existing is not None:
        return existing
    intent = data.get("intent", "draft")
    ensure(intent in ("draft", "publish"), 400, "invalid_intent", "请选择保存草稿或发布。")
    values = fields(data, circle, user)
    state = "open" if intent == "publish" else "draft"
    if state == "open":
        check_publish(values, now)
    columns = ",".join(values)
    placeholders = ",".join("?" for _ in values)
    task_id = connection.execute(
        f"INSERT INTO tasks(circle_id,author_id,request_key,state,created_at,{columns}) VALUES (?,?,?,?,?,{placeholders})",
        (circle["id"], user["id"], key, state, now, *values.values())).lastrowid
    if reward:
        set_bounty(connection, task_id, reward)
    event(connection, circle["id"], user["id"], "published" if state == "open" else "draft_saved",
          now, task_id=task_id, after=state)
    return task_row(connection, circle["id"], task_id)


def editable(connection, task):
    if task["state"] == "open" and bounty(connection, task["id"]):
        return False
    return task["state"] in ("draft", "open") and connection.execute(
        "SELECT 1 FROM events WHERE task_id=? AND kind='claimed' LIMIT 1", (task["id"],)).fetchone() is None


def check_version(task, data, *, required=False):
    if required or "version" in data:
        ensure(type(data.get("version")) is int and data["version"] == task["version"],
               409, "version_changed", "这件小事已有更新，请查看最新进度后再操作。")


def edit(connection, task, circle, user, data, now, reward=None):
    own_task(task, user)
    previous_reward = bounty(connection, task["id"])
    reward = previous_reward if reward is None else reward
    values = fields(data, circle, user)
    intent = data.get("intent", "draft")
    ensure(intent in ("draft", "publish"), 400, "invalid_intent", "请选择保存或发布。")
    version = data.get("version")
    # The response to a successful edit may have been lost. A matching immediate replay adds no event.
    if (type(version) is int and version == task["version"] - 1 and task["state"] in ("draft", "open")
            and (intent == "draft" or task["state"] == "open") and reward == previous_reward
            and all(task[key] == value for key, value in values.items())):
        return task
    ensure(editable(connection, task), 409, "task_locked", "已认领或已托管悬赏的请求不能修改。")
    ensure(task["state"] == "draft" or reward == previous_reward, 409, "task_locked", "悬赏金额只能在发布前设置。")
    check_version(task, data, required=True)
    publishing = task["state"] == "draft" and intent == "publish"
    state = "open" if publishing else task["state"]
    if state == "open":
        check_publish(values, now)
    if reward != previous_reward:
        set_bounty(connection, task["id"], reward)
    return move(connection, task, user, now, "published" if publishing else "edited", state, **values)


def own_task(task, user):
    ensure(task["author_id"] == user["id"], 403, "author_only", "这一步需要发起者操作。")


def current_helper(task, user):
    ensure(task["helper_id"] == user["id"], 403, "helper_only", "只有当前帮手可以操作。")


def claim(connection, task, user, data, now):
    ensure(task["author_id"] != user["id"], 409, "self_claim", "不能认领自己发布的任务。")
    if task["state"] == "claimed" and task["helper_id"] == user["id"] and task["due"] > now:
        return task
    ensure(task["state"] == "open", 409, "already_claimed", "这件小事已经被认领或关闭，已更新可用任务。")
    ensure(task["deadline"] > now, 409, "expired", "已过截止时间，不能再认领。")
    ensure(active_member(connection, task["circle_id"], task["author_id"]), 409, "author_left", "发起者已退出圈子，请等待管理员处理。")
    check_version(task, data)
    return move(connection, task, user, now, "claimed", "claimed", helper_id=user["id"],
                due=min(now + DAY, task["deadline"]), claim_source=source(data, user))


def submit(connection, task, user, data, now):
    current_helper(task, user)
    body = text(data.get("body", ""), "交付说明", 2000, True)
    url = link(data.get("link", ""))
    if task["state"] == "pending":
        previous = connection.execute("SELECT body, link FROM deliveries WHERE task_id = ? ORDER BY id DESC LIMIT 1",
                                      (task["id"],)).fetchone()
        if previous and (previous["body"], previous["link"]) == (body, url):
            return task
    ensure(task["state"] in ("claimed", "revision"), 409, "wrong_state", "现在无法提交，请刷新查看任务进度。")
    ensure(task["due"] > now, 409, "expired", "交付期限已过，请联系圈子管理员处理。")
    check_version(task, data)
    connection.execute("INSERT INTO deliveries(task_id,helper_id,body,link,created_at) VALUES (?,?,?,?,?)",
                       (task["id"], user["id"], body, url, now))
    return move(connection, task, user, now, "delivered", "pending", pending_since=now, due=None)


def confirm(connection, task, user, data, now):
    own_task(task, user)
    if task["state"] == "completed":
        return task
    ensure(task["state"] == "pending", 409, "wrong_state", "请等帮手提交交付后再确认。")
    check_version(task, data)
    return move(connection, task, user, now, "completed", "completed", pending_since=None)


def settle_reward(connection, task, user, data, now):
    current_helper(task, user)
    if task["state"] == "completed":
        return task
    ensure(task["state"] == "pending" and task["pending_since"] + DAY <= now,
           409, "confirmation_open", "须在交付满 24 小时后才能领取逾期悬赏。")
    check_version(task, data)
    return move(connection, task, user, now, "completed", "completed", pending_since=None)


def revise(connection, task, user, data, now):
    own_task(task, user)
    ensure(task["state"] == "pending" and not task["revision_used"], 409, "revision_used", "每件小事只能要求补充一次。")
    check_version(task, data)
    reason = text(data.get("reason", ""), "需要补充的原因", 480, True)
    return move(connection, task, user, now, "revision_requested", "revision", reason="needs_original_criteria",
                revision_used=1, revision_reason=reason, due=now + DAY, pending_since=None)


def release_claim(connection, task, user, now):
    # Retain the final source of the vacated claim for pilot summaries, including an admin correction.
    if task["claim_source"] is not None:
        event(connection, task["circle_id"], user["id"], "claim_source_released", now,
              task_id=task["id"], reason=task["claim_source"])
    return update_task(connection, task, state="reopen", helper_id=None, due=None, pending_since=None,
                       claim_source=None, revision_reason="")


def abandon(connection, task, user, data, now):
    current_helper(task, user)
    ensure(task["state"] in ("claimed", "revision"), 409, "wrong_state", "已交付的任务请联系管理员处理。")
    check_version(task, data)
    after = release_claim(connection, task, user, now)
    event(connection, task["circle_id"], user["id"], "helper_left", now,
          task_id=task["id"], before=task["state"], after=after["state"], reason="voluntary_exit")
    return after


def reopen(connection, task, circle, user, data, now):
    own_task(task, user)
    ensure(task["state"] == "reopen" or (task["state"] == "open" and task["deadline"] <= now),
           409, "wrong_state", "这个状态下不能重新开放。")
    check_version(task, data)
    until = task["deadline"] if data.get("keep_deadline") is True else deadline(data.get("deadline"), circle)
    ensure(until is not None and until > now, 400, "invalid_deadline", "请确认原截止仍有效，或选择新的未来截止时间。")
    if bounty(connection, task["id"]):
        ensure(until == task["deadline"], 409, "bounty_deadline", "悬赏须沿用托管时的截止时间。")
    return move(connection, task, user, now, "reopened", "open", deadline=until)


def cancel(connection, task, user, data, now):
    own_task(task, user)
    if task["state"] == "cancelled":
        return task
    refundable = bounty(connection, task["id"]) and (
        task["state"] == "reopen" or (task["state"] == "claimed" and task["deadline"] <= now))
    ensure(task["state"] == "open" or refundable, 409, "wrong_state", "任务当前无法取消。")
    check_version(task, data)
    return move(connection, task, user, now, "cancelled", "cancelled")


def name_for(connection, circle_id, user_id):
    if user_id is None:
        return None
    row = connection.execute(
        "SELECT u.name, m.active FROM users u JOIN members m ON m.user_id = u.id WHERE m.circle_id = ? AND u.id = ?",
        (circle_id, user_id)).fetchone()
    return row["name"] if row and row["active"] else "已退出成员"


def seed_example(store):
    if not store.demo:
        return
    with store.connection(write=True) as connection:
        user = connection.execute("SELECT * FROM users WHERE username='demo-a' AND demo=1").fetchone()
        circle = connection.execute("SELECT * FROM circles ORDER BY id LIMIT 1").fetchone()
        if user is None or circle is None or circle["ended_at"] is not None:
            return
        now = store.clock()
        zone = timezone(timedelta(minutes=circle["utc_offset"]))
        create(connection, circle, user, {
            "request_key": "00000000000000000000000000000001", "intent": "publish",
            "title": "用手机试一下作品集首页", "outcome": "告诉我第一眼会点哪里、在哪一步卡住。",
            "criteria": "用同一台手机走一遍首页，写一个卡点和一条优先建议。",
            "minutes": 15, "category": "playtest", "deadline": datetime.fromtimestamp(now + 7 * DAY, zone).strftime("%Y-%m-%dT%H:%M"),
        }, now)


def view(connection, task, user, now, detail=True):
    owner = task["author_id"] == user["id"]
    helper = task["helper_id"] == user["id"]
    state = task["state"]
    ensure(state != "draft" or owner, 404, "not_found", "没有找到这件小事。")
    public = {key: task[key] for key in ("id", "state", "title", "outcome", "criteria", "category", "minutes", "deadline", "version")}
    public.update(own=owner, helping=helper, demo=task["publish_source"] == "demo")
    reward = bounty(connection, task["id"]) if public["demo"] else 0
    if reward:
        public["reward"] = reward
    if state == "removed":
        return {"id": task["id"], "state": state, "title": "已下架的请求", "own": owner, "helping": helper}
    public["author"] = name_for(connection, task["circle_id"], task["author_id"])
    public["expired"] = (state == "open" and task["deadline"] <= now
                         or state in ("claimed", "revision") and task["due"] <= now)
    public["claimable"] = (state == "open" and not owner and not public["expired"]
                           and active_member(connection, task["circle_id"], task["author_id"]))
    if detail:
        delivery_sql = "SELECT id, body, link, created_at, helper_id FROM deliveries WHERE task_id = ?"
        params = (task["id"],)
        if not owner:
            delivery_sql += " AND helper_id = ?"
            params += (user["id"],)
        public["deliveries"] = [dict(row) for row in connection.execute(delivery_sql + " ORDER BY id", params)]
        if owner or helper:
            public.update(private_link=task["private_link"], due=task["due"], pending_since=task["pending_since"],
                          revision_used=bool(task["revision_used"]), revision_reason=task["revision_reason"],
                          helper=name_for(connection, task["circle_id"], task["helper_id"]),
                          publish_source=task["publish_source"], in_event=bool(task["in_event"]))
            if owner:
                public["editable"] = editable(connection, task)
            if reward and helper and state == "pending":
                public["settle_at"] = task["pending_since"] + DAY
            completion = connection.execute(
                "SELECT id, occurred_at FROM events WHERE task_id = ? AND kind = 'completed'", (task["id"],)).fetchone()
            public["completion"] = dict(completion) if completion else None
    return public


def browse(connection, circle, user, now, available_only):
    sql = "SELECT * FROM tasks WHERE circle_id = ? AND state = 'open'"
    params = (circle["id"],)
    if available_only:
        sql += " AND deadline > ? AND author_id <> ? AND EXISTS (SELECT 1 FROM members m WHERE m.circle_id = tasks.circle_id AND m.user_id = tasks.author_id AND m.active = 1)"
        params += (now, user["id"])
    return [view(connection, task, user, now, detail=False) for task in connection.execute(sql + " ORDER BY deadline,id", params)]


def mine(connection, circle, user, now):
    base = "SELECT * FROM tasks WHERE circle_id = ?"
    authored = connection.execute(base + " AND author_id = ? ORDER BY id DESC", (circle["id"], user["id"]))
    helped = connection.execute(base + """ AND EXISTS (SELECT 1 FROM events WHERE task_id = tasks.id
                               AND kind = 'claimed' AND actor_id = ?) ORDER BY id DESC""", (circle["id"], user["id"]))
    return {"authored": [view(connection, task, user, now, detail=False) for task in authored],
            "helped": [view(connection, task, user, now, detail=False) for task in helped]}
