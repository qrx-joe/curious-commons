"use strict";

const stages = ["待认领", "已认领", "已交付", "已结算", "已取消"];
const stageTones = ["warm", "neutral", "warm", "green", "neutral"];
const members = ["A", "B", "C"];
const roles = ["A", "B", "C", "D"];
const actionLabels = {
  publish: "发布任务",
  claim: "认领",
  submit: "交付",
  confirm: "确认结算",
  settle_after_timeout: "逾期结算",
  cancel: "取消并取回",
  abandon: "退出",
  fast_forward: "快进 1 天",
};
const messages = new Map([
  ["no such task", "没有这个任务。"],
  ["not a member", "只有成员名单里的人可以发布和认领。"],
  ["title required", "任务需要一个标题。"],
  ["reward required", "悬赏积分要大于 0。"],
  ["insufficient credits", "当前身份的余额不够。"],
  ["self claim", "不能认领自己发布的任务。"],
  ["not open", "任务已被认领或已经结束。"],
  ["past deadline", "已过截止时间，不能再认领或交付。"],
  ["only helper", "只有认领者可以交付、退出或逾期结算。"],
  ["not claimed", "任务不在「已认领」阶段。"],
  ["note required", "交付时需要写一条说明。"],
  ["only requester", "只有发布者可以确认或取消。"],
  ["not submitted", "任务还没有交付，或已经结算。"],
  ["confirmation window open", "确认窗口还没结束，可以快进时间后再试。"],
  ["cannot cancel", "交付后不能取消，只能确认或等待逾期结算。"],
  ["helper still working", "认领者仍在履约期内，到期后才能取回。"],
]);
const requestErrors = new Map([
  ["text too long", "文字太长。标题最多约 21 个汉字，交付说明最多约 32 个汉字。"],
  ["board full", "任务板已满，请重新开始演示。"],
]);
const addressPattern = /^0x[0-9a-f]{40}$/i;
const sessionPattern = /^[0-9a-f]{32}$/;

const byId = (id) => document.getElementById(id);
const connection = byId("connection");
const tasks = byId("tasks");
const history = byId("history");
const primary = byId("publish-button");
const restart = byId("restart");
const refresh = byId("refresh");
const fastForward = byId("fast-forward");
const taskFeedback = byId("task-feedback");
const publishFeedback = byId("publish-feedback");
const evidenceFeedback = byId("evidence-feedback");
const testButtons = [...document.querySelectorAll("[data-test]")];
const timeFormat = new Intl.DateTimeFormat("zh-CN", { timeStyle: "medium" });
let state = null;
let connected = false;
let busy = false;

function selectedRole(group) {
  return document.querySelector(`input[name="${group}"]:checked`).value;
}

function showConnection(label, tone) {
  byId("connection-label").textContent = label;
  connection.dataset.tone = tone;
}

function announce(message, tone = "neutral", target = taskFeedback) {
  target.dataset.tone = tone;
  target.textContent = message;
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function isRole(value) {
  return roles.includes(value);
}

function isResult(result) {
  return result && isRole(result.role) && Object.hasOwn(actionLabels, result.action)
    && (result.task === null || (Number.isSafeInteger(result.task) && result.task >= 0))
    && (result.reason === null || messages.has(result.reason))
    && typeof result.time === "string" && Number.isFinite(Date.parse(result.time));
}

function isTask(task) {
  return task && Number.isSafeInteger(task.id) && task.id >= 0
    && typeof task.title === "string" && stages[task.status] !== undefined
    && members.includes(task.requester)
    && (task.helper === null || members.includes(task.helper))
    && (task.closed_by === null || members.includes(task.closed_by))
    && Number.isSafeInteger(task.reward) && task.reward >= 0
    && Number.isSafeInteger(task.deadline) && Number.isSafeInteger(task.submitted_at)
    && typeof task.note === "string";
}

function isSnapshot(snapshot) {
  const accounts = snapshot?.accounts;
  const numbers = [snapshot?.now, snapshot?.skips, snapshot?.recruit_window,
    snapshot?.confirm_window, snapshot?.escrow, snapshot?.supply];
  return Boolean(snapshot)
    && typeof snapshot.session === "string" && sessionPattern.test(snapshot.session)
    && typeof snapshot.contract === "string" && addressPattern.test(snapshot.contract)
    && roles.every((role) => typeof accounts?.[role] === "string" && addressPattern.test(accounts[role])
      && numbers.push(snapshot.balances?.[role]))
    && numbers.every((value) => Number.isSafeInteger(value) && value >= 0)
    && Array.isArray(snapshot.tasks) && snapshot.tasks.every(isTask)
    && Array.isArray(snapshot.history) && snapshot.history.every(isResult);
}

function updateControls() {
  const disabled = busy || !connected;
  const role = selectedRole("role");
  byId("role-hint").textContent = !state
    ? "连接模拟器后即可操作。"
    : members.includes(role)
      ? `${role} 是成员，可用 ${state.balances[role]} 分。`
      : "D 不在成员名单里，不能发布、认领或交付。";
  primary.setAttribute("aria-disabled", String(disabled));
  restart.setAttribute("aria-disabled", String(disabled));
  fastForward.setAttribute("aria-disabled", String(disabled));
  refresh.setAttribute("aria-disabled", String(busy || location.protocol === "file:"));
  for (const button of testButtons) button.setAttribute("aria-disabled", String(disabled));
  for (const button of tasks.querySelectorAll("button[data-act]")) button.setAttribute("aria-disabled", String(disabled));
}

function remaining(until) {
  const seconds = until - state.now;
  if (seconds <= 0) return "";
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (!hours) return `${minutes} 分`;
  return minutes ? `${hours} 小时 ${minutes} 分` : `${hours} 小时`;
}

function timingFor(task) {
  if (task.status === 0 || task.status === 1) {
    const left = remaining(task.deadline);
    if (!left) return "已过截止时间，发布者可以取回积分。";
    return task.status === 0 ? `可认领和交付：还剩 ${left}。` : `认领者需在 ${left} 内交付。`;
  }
  if (task.status === 2) {
    const left = remaining(task.submitted_at + state.confirm_window);
    return left ? `等待 ${task.requester} 确认：还剩 ${left}。`
      : `确认窗口已过，${task.helper} 可以逾期结算。`;
  }
  if (task.status === 3) {
    const how = task.closed_by === task.helper ? `${task.helper} 逾期结算` : `${task.requester} 确认`;
    return `${task.reward} 分已记给 ${task.helper}（${how}）。`;
  }
  return `${task.reward} 分已退回 ${task.requester}。`;
}

// Buttons only suggest the next step for the selected member. The contract still checks each write.
function actionsFor(task, role) {
  const requester = role === task.requester;
  const helper = role === task.helper;
  if (task.status === 0) {
    return members.includes(role) ? [[requester ? "cancel" : "claim", requester ? "取消并取回" : "认领"]] : [];
  }
  if (task.status === 1) {
    if (helper) return [["submit", "交付"], ["abandon", "退出"]];
    return requester ? [["cancel", "取消并取回"]] : [];
  }
  if (task.status === 2) {
    return requester ? [["confirm", "确认并结算"]]
      : helper ? [["settle_after_timeout", "逾期结算"]] : [];
  }
  return [];
}

function renderTasks() {
  // A delivery note that was being typed survives the redraw that follows another action.
  const drafts = new Map([...tasks.querySelectorAll("input[data-note]")]
    .map((input) => [input.dataset.note, input.value]));
  const role = selectedRole("role");
  const quiet = ["abandon", "cancel", "settle_after_timeout"];
  const rows = state.tasks.slice().reverse().map((task) => {
    const card = element("li", "task-card");
    card.dataset.task = task.id;
    card.dataset.status = task.status;
    const pill = element("span", "pill", stages[task.status]);
    pill.dataset.tone = stageTones[task.status];
    const head = element("div", "task-head");
    head.append(pill, element("span", "task-id", `#${task.id}`), element("span", "task-reward", `${task.reward} 分`));
    card.append(
      head,
      element("h3", "", task.title),
      element("p", "task-meta", `由 ${task.requester} 发布${task.helper ? ` · ${task.helper} 认领` : ""}`),
      element("p", "task-timing", timingFor(task)),
    );
    if (task.note) card.append(element("p", "task-note", `交付说明：${task.note}`));

    const actions = actionsFor(task, role);
    if (actions.length) {
      const row = element("div", "task-actions");
      for (const [action, label] of actions) {
        if (action === "submit") {
          const field = element("label", "note-field", "交付说明");
          const input = element("input");
          input.type = "text";
          input.dataset.note = task.id;
          input.autocomplete = "off";
          input.placeholder = "写一句做了什么，最多约 32 个汉字";
          input.setAttribute("aria-label", `任务 ${task.id} 的交付说明`);
          if (drafts.has(String(task.id))) input.value = drafts.get(String(task.id));
          field.append(input);
          row.append(field);
        }
        const button = element("button", `button ${quiet.includes(action) ? "button-secondary" : "button-primary"}`, label);
        button.type = "button";
        button.dataset.act = action;
        row.append(button);
      }
      card.append(row);
    }
    return card;
  });

  tasks.replaceChildren(...rows);
  tasks.hidden = rows.length === 0;
  byId("tasks-empty").hidden = rows.length > 0;
  byId("task-count").textContent = rows.length ? `${rows.length} 个任务` : "";

  const select = byId("test-task");
  const current = select.value;
  select.replaceChildren(new Option("选择任务", ""),
    ...state.tasks.map((task) => new Option(`#${task.id} ${task.title}`, String(task.id))));
  if (state.tasks.some((task) => String(task.id) === current)) select.value = current;
}

function renderHistory(entries) {
  const rows = entries.map((entry) => {
    const row = document.createElement("li");
    const pill = element("span", "pill", entry.reason ? "合约拒绝" : "执行成功");
    pill.dataset.tone = entry.reason ? "error" : "green";
    const what = entry.task === null ? actionLabels[entry.action]
      : `${actionLabels[entry.action]} #${entry.task}`;
    const timestamp = document.createElement("time");
    timestamp.dateTime = entry.time;
    timestamp.textContent = timeFormat.format(new Date(entry.time));
    row.append(pill, element("span", "", `${entry.role} · ${what}${entry.reason ? ` · ${entry.reason}` : ""}`), timestamp);
    return row;
  });

  history.replaceChildren(...rows);
  history.hidden = rows.length === 0;
  byId("history-count").textContent = rows.length ? `${rows.length} 条操作` : "";
  byId("history-empty").hidden = rows.length > 0;
}

function resetWorkspace() {
  document.querySelector('input[name="role"][value="A"]').checked = true;
  document.querySelector('input[name="test-role"][value="A"]').checked = true;
  byId("publish").reset();
  byId("test-task").value = "";
  byId("test-note").value = "";
  const verification = byId("evidence");
  const focusWasInside = verification.contains(document.activeElement);
  verification.open = false;
  if (focusWasInside) verification.querySelector("summary").focus();
  announce("", "neutral", evidenceFeedback);
  announce("", "neutral", publishFeedback);
}

function render(snapshot) {
  state = snapshot;
  for (const role of roles) byId(`balance-${role}`).textContent = state.balances[role];
  byId("escrow").textContent = state.escrow;
  byId("supply").textContent = state.supply;
  const held = members.reduce((sum, role) => sum + state.balances[role], 0);
  byId("ledger-note").textContent = `成员手中 ${held} 分，任务中 ${state.escrow} 分，合计 ${state.supply} 分。`;
  byId("clock-label").textContent = state.skips
    ? `模拟时钟已快进 ${state.skips} 天。截止时间和确认窗口按这个时钟计算。`
    : "模拟时钟从现在开始。认领交付和确认各有 1 天窗口。";
  byId("contract-address").textContent = state.contract;
  for (const role of roles) byId(`account-${role.toLowerCase()}`).textContent = state.accounts[role];
  renderTasks();
  renderHistory(state.history);
  updateControls();
}

function success(action, role, task) {
  switch (action) {
    case "publish": {
      const published = task ?? state.tasks.at(-1);
      return `${role} 发布了任务 #${published.id}，${published.reward} 分从余额存入托管。`;
    }
    case "claim": return `${role} 认领了任务 #${task.id}。`;
    case "submit": return `${role} 交付了任务 #${task.id}，等待 ${task.requester} 确认。`;
    case "confirm": return `${role} 确认完成，${task.reward} 分记给 ${task.helper}。`;
    case "settle_after_timeout": return `发布者未在确认窗口内回应，${role} 逾期结算，得到 ${task.reward} 分。`;
    case "cancel": return `任务 #${task.id} 已取消，${task.reward} 分退回 ${role}。`;
    case "abandon": return `${role} 退出了任务 #${task.id}，任务重新开放认领。`;
    // No other action remains. Fast-forward only moves the clock.
    default: return "模拟时钟快进 1 天。已过截止的任务现在可以取回或逾期结算。";
  }
}

// Returns whether the action ran and the contract accepted it.
async function request(action = null, { role = selectedRole("role"), fields = {}, target = taskFeedback, initial = false } = {}) {
  if (busy || location.protocol === "file:" || (action && !connected)) return false;
  busy = true;
  updateControls();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  const options = { cache: "no-store", signal: controller.signal };
  let url = "/api/board";
  if (!initial) announce(action ? "正在调用本地合约…" : "正在读取模拟器…", "neutral", target);
  if (action) {
    url = action === "restart" ? "/api/board/restart" : "/api/board/action";
    options.method = "POST";
    options.headers = { "Content-Type": "application/json" };
    // Include the session the user saw, so a stale tab cannot write into a fresh board.
    options.body = JSON.stringify(action === "restart"
      ? { session: state.session } : { role, action, session: state.session, ...fields });
  }
  let accepted = false;

  try {
    const response = await fetch(url, options);
    const data = await response.json();
    if (!response.ok && response.status !== 400 && response.status !== 409) throw new Error("HTTP failure");
    // The server refused the request itself, so there is no new reading to show.
    if (response.status === 400) {
      announce(requestErrors.get(data.error) ?? "请求未被接受。请检查标题、积分和交付说明。", "error", target);
      return false;
    }
    const sessionChanged = response.status === 409 && data.error === "session changed";
    const refused = response.status === 409 && typeof data.error === "string";
    const snapshot = action ? data.state : data;
    // A restart returns only the new reading, with no single result to check.
    const carriesResult = action && action !== "restart";
    if (!isSnapshot(snapshot) || (carriesResult && !refused && !isResult(data.result))) throw new Error("Malformed response");

    if (state && snapshot.session !== state.session) resetWorkspace();
    render(snapshot);
    connected = true;
    showConnection("本地模拟", "green");
    if (sessionChanged) {
      const visibleFeedback = target === evidenceFeedback ? taskFeedback : target;
      announce("演示会话已更新。已同步当前任务板，请重新操作。", "neutral", visibleFeedback);
    } else if (refused) {
      announce(requestErrors.get(data.error) ?? "操作未被接受。", "error", target);
    } else if (!action) {
      if (!initial) {
        announce(`账本已刷新。成员手中 ${members.reduce((sum, item) => sum + snapshot.balances[item], 0)} 分，任务中 ${snapshot.escrow} 分。`, "neutral", target);
      }
    } else if (action === "restart") {
      announce("已开启新演示。三位成员各有 10 分，任务板为空。", "green", target);
      if (document.activeElement === restart) byId("title").focus();
    } else {
      const { result } = data;
      if (result.reason) {
        announce(`合约拒绝：${messages.get(result.reason)} (${result.reason})`, "error", target);
      } else {
        const task = result.task === null ? null : snapshot.tasks.find((item) => item.id === result.task);
        announce(success(action, result.role, task), "green", target);
        accepted = true;
      }
    }
  } catch {
    // A request can time out after execution. A manual read reconciles it safely.
    connected = false;
    showConnection(state ? "读数可能过期" : "连接失败", "error");
    announce(action ? "未收到执行结果。请刷新读数，确认实际状态后再操作。"
      : "无法读取模拟器。确认本地服务运行后，点击刷新读数。", "error", target);
  } finally {
    clearTimeout(timeout);
    busy = false;
    updateControls();
  }
  return accepted;
}

byId("board-role").addEventListener("change", () => {
  if (state) renderTasks();
  updateControls();
});
byId("publish").addEventListener("submit", async (event) => {
  event.preventDefault();
  // The form does not judge the title or reward. The contract answers with its own rule.
  const accepted = await request("publish", {
    fields: { title: byId("title").value.trim(), reward: Number(byId("reward").value) },
    target: publishFeedback,
  });
  if (accepted) byId("title").value = "";
});
tasks.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-act]");
  if (!button) return;
  const card = button.closest(".task-card");
  const fields = { task: Number(card.dataset.task) };
  if (button.dataset.act === "submit") fields.note = card.querySelector("input[data-note]").value.trim();
  request(button.dataset.act, { fields });
});
for (const button of testButtons) {
  button.addEventListener("click", () => {
    const id = byId("test-task").value;
    if (id === "") {
      announce("先选择一个任务。", "warm", evidenceFeedback);
      return;
    }
    const fields = { task: Number(id) };
    if (button.dataset.test === "submit") fields.note = byId("test-note").value.trim();
    request(button.dataset.test, { role: selectedRole("test-role"), fields, target: evidenceFeedback });
  });
}
refresh.addEventListener("click", () => request());
restart.addEventListener("click", () => request("restart"));
fastForward.addEventListener("click", () => request("fast_forward"));
if (location.protocol === "file:") {
  showConnection("离线预览", "warm");
  announce("界面已打开。按 README 启动本地服务后，即可执行合约操作。", "warm");
  updateControls();
} else {
  request(null, { initial: true });
}
