"use strict";

const stages = ["待认领", "已认领", "已结算"];
const roles = { A: "A 请求者", B: "B 帮忙者" };
const nextSteps = [
  {
    role: "B", action: "claim", label: "以 B 认领任务",
    hint: "认领后，只有 A 可以确认并结算。", ledger: "A 确认后，托管积分转给 B。",
  },
  {
    role: "A", action: "complete", label: "以 A 确认并结算",
    hint: "模拟试玩已经完成。确认后积分立即到账。", ledger: "B 已认领，正在等待 A 确认。",
  },
  {
    role: "A", action: "complete", label: "验证重复结算",
    hint: "再试一次，查看合约是否拒绝重复结算。", ledger: "结算完成。积分已从托管转给 B。",
  },
];
const zeroAddress = `0x${"0".repeat(40)}`;
const addressPattern = /^0x[0-9a-f]{40}$/i;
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
const refresh = byId("refresh");
const progress = [...document.querySelectorAll(".progress li")];
const buttons = [...document.querySelectorAll("[data-action]")];
const history = byId("history");
const timeFormat = new Intl.DateTimeFormat("zh-CN", { timeStyle: "medium" });
let state = null;
let connected = false;
let busy = false;

function currentRole() {
  return document.querySelector('input[name="role"]:checked').value;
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
    && addresses.every((address) => typeof address === "string" && addressPattern.test(address))
    && balances.every((value) => Number.isSafeInteger(value) && value >= 0)
    && Array.isArray(snapshot.history) && snapshot.history.every(isResult);
}

function updateControls() {
  const role = currentRole();
  const disabled = busy || !connected;
  const next = connected ? nextSteps[state.status] : null;
  let label = "等待连接";
  let hint = "连接模拟器后即可操作。";
  if (next) {
    const needsSwitch = role !== next.role;
    label = needsSwitch ? `切换到 ${roles[next.role]}` : next.label;
    hint = needsSwitch ? `下一步由 ${roles[next.role]} 操作。` : next.hint;
  }

  byId("primary-label").textContent = busy ? "正在处理…" : label;
  byId("action-hint").textContent = hint;
  byId("test-role").textContent = `当前身份为 ${roles[role]}。使用下面的入口验证合约规则。`;
  primary.setAttribute("aria-disabled", String(disabled));
  for (const button of buttons) {
    button.setAttribute("aria-disabled", String(disabled));
  }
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

function render(snapshot) {
  state = snapshot;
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
  byId("ledger-note").textContent = nextSteps[state.status].ledger;
  byId("contract-address").textContent = state.contract;
  byId("account-a").textContent = state.accounts.A;
  byId("account-b").textContent = state.accounts.B;
  renderHistory(state.history);
}

async function request(action = null, { target = feedback, initial = false } = {}) {
  if (busy || (action && !connected) || location.protocol === "file:") return;

  busy = true;
  updateControls();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  const options = { cache: "no-store", signal: controller.signal };
  if (action) {
    options.method = "POST";
    options.headers = { "Content-Type": "application/json" };
    options.body = JSON.stringify({ role: currentRole(), action });
  }
  if (!initial) announce(action ? "正在调用本地合约…" : "正在读取模拟器…", "neutral", target);

  try {
    const response = await fetch(action ? "/api/action" : "/api/state", options);
    if (!response.ok && !(action && response.status === 409)) throw new Error("HTTP failure");
    const data = await response.json();
    const snapshot = action ? data.state : data;
    if (!isSnapshot(snapshot) || (action && !isResult(data.result))) throw new Error("Malformed response");

    render(snapshot);
    connected = true;
    showConnection("本地模拟", "green");
    if (action && data.result.reason) {
      const reason = data.result.reason;
      const explanation = reason === "not claimed" && state.status === 2
        ? "这笔积分已经结算。" : messages.get(reason);
      announce(`合约拒绝：${explanation} (${reason})`, "error", target);
    } else if (action) {
      const result = action === "claim" ? "B 已认领任务。" : `结算完成，B 到账 ${state.balances.B} 分。`;
      announce(result, "green", target);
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
  }
}

document.querySelector(".role-control").addEventListener("change", updateControls);
primary.addEventListener("click", () => {
  if (!connected || busy) return;
  const next = nextSteps[state.status];
  if (currentRole() !== next.role) {
    // A role change is never a write. The new button label requires a separate click.
    document.querySelector(`input[name="role"][value="${next.role}"]`).checked = true;
    updateControls();
    announce(`已切换到 ${roles[next.role]}。`);
    return;
  }
  request(next.action);
});
for (const button of buttons) {
  button.addEventListener("click", () => request(button.dataset.action, { target: evidenceFeedback }));
}
refresh.addEventListener("click", () => request());
if (location.protocol === "file:") {
  showConnection("离线预览", "warm");
  announce("界面已打开。按 README 启动本地服务后，即可执行合约操作。", "warm");
  updateControls();
} else {
  request(null, { initial: true });
}
