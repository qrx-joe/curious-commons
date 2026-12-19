"use strict";

const stages = ["待认领", "待确认", "已结算"];
const roles = { A: "A 请求者", B: "B 帮忙者" };
const taskActions = [
  {
    role: "B", action: "claim", label: "认领任务",
    hint: "认领后，由请求者 A 确认试玩结果。",
  },
  {
    role: "A", action: "complete", label: "确认完成并结算",
    hint: "确认试玩结束后，托管积分会转给 B。",
  },
];
const ledgerNotes = [
  "A 确认后，托管积分转给 B。",
  "B 已认领，正在等待 A 确认。",
  "结算完成。积分已从托管转给 B。",
];
const zeroAddress = `0x${"0".repeat(40)}`;
const addressPattern = /^0x[0-9a-f]{40}$/i;
const sessionPattern = /^[0-9a-f]{32}$/;
const messages = new Map([
  ["not open", "任务已被认领或结算。"],
  ["self claim", "请求者不能认领自己的任务。"],
  ["only requester", "只有请求者 A 可以确认和结算。"],
  ["not claimed", "只有已认领且尚未结算的任务可以确认。"],
]);

const byId = (id) => document.getElementById(id);
const taskStatus = byId("task-status");
const connection = byId("connection");
const feedback = byId("feedback");
const evidenceFeedback = byId("evidence-feedback");
const primary = byId("primary-action");
const taskControls = byId("task-controls");
const taskResult = byId("task-result");
const resultTitle = byId("result-title");
const refresh = byId("refresh");
const restart = byId("restart");
const progress = [...document.querySelectorAll(".progress li")];
const buttons = [...document.querySelectorAll("[data-action]")];
const history = byId("history");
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

function announce(message, tone = "neutral", target = feedback) {
  target.dataset.tone = tone;
  target.textContent = message;
}

function isResult(result) {
  return result && ["A", "B"].includes(result.role)
    && ["claim", "complete"].includes(result.action)
    && (result.reason === null || messages.has(result.reason))
    && typeof result.time === "string" && Number.isFinite(Date.parse(result.time));
}

function isSnapshot(snapshot) {
  const addresses = [snapshot?.contract, snapshot?.claimant, snapshot?.accounts?.A, snapshot?.accounts?.B];
  const balances = [snapshot?.escrow, snapshot?.balances?.A, snapshot?.balances?.B];
  return snapshot && [0, 1, 2].includes(snapshot.status)
    && typeof snapshot.session === "string" && sessionPattern.test(snapshot.session)
    && addresses.every((address) => typeof address === "string" && addressPattern.test(address))
    && balances.every((value) => Number.isSafeInteger(value) && value >= 0)
    && Array.isArray(snapshot.history) && snapshot.history.every(isResult);
}

function updateControls() {
  const disabled = busy || !connected;
  const next = state && taskActions[state.status];
  const wrongRole = next && selectedRole("role") !== next.role;
  let hint = state ? "请先刷新读数，再继续操作。" : "连接模拟器后即可操作。";
  if (connected && next) hint = wrongRole ? `请先选择 ${roles[next.role]}。` : next.hint;

  byId("primary-label").textContent = next ? next.label : "等待连接";
  byId("action-hint").textContent = hint;
  byId("action-hint").toggleAttribute("data-role-needed", Boolean(wrongRole && connected));
  primary.setAttribute("aria-disabled", String(disabled || !next || wrongRole));
  for (const button of buttons) {
    button.setAttribute("aria-disabled", String(disabled));
  }
  restart.setAttribute("aria-disabled", String(disabled));
  refresh.setAttribute("aria-disabled", String(busy || location.protocol === "file:"));
}

function renderHistory(entries) {
  const rows = entries.map((entry) => {
    const row = document.createElement("li");
    const pill = document.createElement("span");
    const summary = document.createElement("span");
    const timestamp = document.createElement("time");

    pill.className = "pill";
    pill.dataset.tone = entry.reason ? "error" : "green";
    pill.textContent = entry.reason ? "合约拒绝" : "执行成功";
    summary.textContent = `${entry.role} · ${entry.action}()${entry.reason ? ` · ${entry.reason}` : ""}`;
    timestamp.dateTime = entry.time;
    timestamp.textContent = timeFormat.format(new Date(entry.time));
    row.append(pill, summary, timestamp);
    return row;
  });

  history.replaceChildren(...rows);
  history.hidden = rows.length === 0;
  byId("history-count").textContent = rows.length ? `${rows.length} 条操作` : "";
  const empty = byId("history-empty");
  empty.textContent = "还没有操作。第一次认领或结算后，这里会显示实际执行结果。";
  empty.hidden = rows.length > 0;
}

function resetWorkspace() {
  document.querySelector('input[name="role"][value="B"]').checked = true;
  document.querySelector('input[name="test-role"][value="A"]').checked = true;
  const verification = byId("verification");
  const focusWasInside = verification.contains(document.activeElement);
  verification.open = false;
  if (focusWasInside) verification.querySelector("summary").focus();
  announce("", "neutral", evidenceFeedback);
}

function render(snapshot) {
  const wasSettled = state?.status === 2;
  state = snapshot;
  const settled = state.status === 2;
  const moveFocus = settled && taskControls.contains(document.activeElement);
  taskControls.hidden = settled;
  taskResult.hidden = !settled;
  if (settled) {
    byId("result-detail").textContent = `B 帮忙者已到账 ${state.balances.B} 分。`;
    if (!wasSettled) announce("");
  }
  taskStatus.textContent = stages[state.status];
  taskStatus.dataset.tone = state.status === 0 ? "warm" : "green";
  progress.forEach((step, position) => {
    step.toggleAttribute("data-past", position < state.status);
    if (position === state.status) step.setAttribute("aria-current", "step");
    else step.removeAttribute("aria-current");
  });

  const claimant = state.claimant.toLowerCase();
  byId("claimant").textContent = claimant === zeroAddress ? "尚未认领"
    : claimant === state.accounts.B.toLowerCase() ? "B · 帮忙者" : state.claimant;
  byId("escrow").textContent = state.escrow;
  byId("balance-a").textContent = `${state.balances.A} 分`;
  byId("balance-b").textContent = state.balances.B;
  byId("ledger-note").textContent = ledgerNotes[state.status];
  byId("contract-address").textContent = state.contract;
  byId("account-a").textContent = state.accounts.A;
  byId("account-b").textContent = state.accounts.B;
  renderHistory(state.history);
  if (moveFocus) resultTitle.focus();
}

async function request(action = null, { role, target = feedback, initial = false } = {}) {
  const restarting = action === "restart";
  const contractCall = action === "claim" || action === "complete";
  if (busy || location.protocol === "file:" || (action && !connected)) return;
  if (contractCall && !Object.hasOwn(roles, role)) return;

  busy = true;
  updateControls();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  const options = { cache: "no-store", signal: controller.signal };
  let url = "/api/state";
  let pending = "正在读取模拟器…";
  if (action) {
    url = restarting ? "/api/restart" : "/api/action";
    pending = restarting ? "正在开启新一轮演示…" : "正在调用本地合约…";
    // Include the session the user saw, so a stale tab cannot write into a fresh task.
    const payload = restarting ? { session: state.session } : { role, action, session: state.session };
    options.method = "POST";
    options.headers = { "Content-Type": "application/json" };
    options.body = JSON.stringify(payload);
  }
  if (!initial) announce(pending, "neutral", target);
  let focusTask = false;

  try {
    const response = await fetch(url, options);
    if (!response.ok && !(action && response.status === 409)) throw new Error("HTTP failure");
    const data = await response.json();
    const sessionChanged = response.status === 409 && data.error === "session changed";
    const snapshot = action ? data.state : data;
    if (!isSnapshot(snapshot) || (contractCall && !sessionChanged && !isResult(data.result))) {
      throw new Error("Malformed response");
    }

    const newSession = state && snapshot.session !== state.session;
    if (newSession) resetWorkspace();
    render(snapshot);
    connected = true;
    showConnection("本地模拟", "green");
    if (sessionChanged) {
      announce("演示会话已更新。已同步当前任务，请重新操作。");
    } else if (restarting) {
      announce(`已开启新演示。当前为 B 帮忙者，托管 ${state.escrow} 分。`, "green");
      focusTask = true;
    } else if (contractCall && data.result.reason) {
      const reason = data.result.reason;
      const explanation = reason === "not claimed" && state.status === 2
        ? "这笔积分已经结算。" : messages.get(reason);
      announce(`合约拒绝：${explanation} (${reason})`, "error", target);
    } else if (contractCall) {
      const result = action === "claim" ? "B 已认领任务。" : `结算完成，B 到账 ${state.balances.B} 分。`;
      announce(action === "complete" && target === feedback ? "" : result, "green", target);
    } else if (!initial) {
      announce(`账本已刷新。托管 ${state.escrow} 分，B 到账 ${state.balances.B} 分。`, "neutral", target);
    }
  } catch {
    // A request can time out after execution. A manual read reconciles it safely.
    connected = false;
    showConnection(state ? "读数可能过期" : "连接失败", "error");
    announce(action ? "未收到执行结果。请刷新读数，确认实际状态后再操作。" : "无法读取模拟器。确认本地服务运行后，点击刷新读数。", "error", target);
  } finally {
    clearTimeout(timeout);
    busy = false;
    updateControls();
    if (focusTask && document.activeElement === restart) primary.focus();
  }
}

byId("task-role").addEventListener("change", updateControls);
primary.addEventListener("click", () => {
  const next = state && taskActions[state.status];
  const role = selectedRole("role");
  // The task button never changes roles. The contract still checks each write.
  if (!next || role !== next.role) return;
  request(next.action, { role });
});
byId("view-history").addEventListener("click", () => {
  byId("verification").open = true;
  byId("history-title").focus();
});
for (const button of buttons) {
  button.addEventListener("click", () => {
    request(button.dataset.action, { role: selectedRole("test-role"), target: evidenceFeedback });
  });
}
refresh.addEventListener("click", () => request());
restart.addEventListener("click", () => request("restart"));
if (location.protocol === "file:") {
  showConnection("离线预览", "warm");
  announce("界面已打开。按 README 启动本地服务后，即可执行合约操作。", "warm");
  updateControls();
} else {
  request(null, { initial: true });
}
