"use strict";

const stages = ["待认领", "已认领", "已结算"];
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
  connection.lastChild.textContent = ` ${label}`;
  connection.dataset.tone = tone;
}

function announce(message, tone = "neutral") {
  feedback.dataset.tone = tone;
  feedback.textContent = message;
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
  let primary = null;
  let hint = "连接模拟器后即可操作。";

  // The highlighting guides the demo. Both actions still reach the contract.
  if (connected && state.status === 0) {
    primary = role === "B" ? "claim" : null;
    hint = role === "B" ? "先以 B 认领任务，再切换为 A 进行结算。" : "切换为 B 认领，或保留 A 试一次会被拒绝的操作。";
  } else if (connected && state.status === 1) {
    primary = role === "A" ? "complete" : null;
    hint = role === "A" ? "确认帮忙完成，合约会把 5 分记给 B。" : "切换为 A 确认，或用 B 试一次权限检查。";
  } else if (connected) {
    primary = role === "A" ? "complete" : "claim";
    hint = role === "A" ? "可再次确认，检查重复结算是否被拒。" : "可再次认领，检查已结算任务是否被拒。";
  }

  for (const button of buttons) {
    const active = button.dataset.action === primary;
    button.classList.toggle("button-primary", active);
    button.classList.toggle("button-secondary", !active);
    button.setAttribute("aria-disabled", String(disabled));
  }
  refresh.setAttribute("aria-disabled", String(busy || location.protocol === "file:"));
  byId("action-hint").textContent = hint;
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
  byId("contract-address").textContent = state.contract;
  byId("account-a").textContent = state.accounts.A;
  byId("account-b").textContent = state.accounts.B;
  renderHistory(state.history);
}

async function request(action = null) {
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
  announce(action ? "正在调用本地合约…" : "正在读取模拟器…");

  try {
    const response = await fetch(action ? "/api/action" : "/api/state", options);
    if (!response.ok && !(action && response.status === 409)) throw new Error("HTTP failure");
    const data = await response.json();
    const snapshot = action ? data.state : data;
    if (!isSnapshot(snapshot) || (action && !isResult(data.result))) throw new Error("Malformed response");

    render(snapshot);
    connected = true;
    showConnection("本地模拟运行中", "green");
    if (action && data.result.reason) {
      const reason = data.result.reason;
      announce(`合约拒绝：${messages.get(reason)} (${reason})`, "error");
    } else if (action) {
      const result = action === "claim" ? "已认领任务" : "已完成结算";
      announce(`${data.result.role} ${result}。托管 ${state.escrow} 分，B 已到账 ${state.balances.B} 分。`, "green");
    } else {
      announce(`已同步最新读数。${stages[state.status]}，托管 ${state.escrow} 分，B 已到账 ${state.balances.B} 分。`);
    }
  } catch {
    // A request can time out after execution. A manual read reconciles it safely.
    connected = false;
    showConnection(state ? "读数可能过期" : "连接失败", "error");
    announce(action ? "未收到执行结果。请刷新读数，确认实际状态后再操作。" : "无法读取模拟器。确认本地服务运行后，点击刷新读数。", "error");
  } finally {
    clearTimeout(timeout);
    busy = false;
    updateControls();
  }
}

document.querySelector(".role-control").addEventListener("change", updateControls);
for (const button of buttons) {
  button.addEventListener("click", () => request(button.dataset.action));
}
refresh.addEventListener("click", () => request());
if (location.protocol === "file:") {
  showConnection("离线预览", "warm");
  announce("界面已打开。按 README 启动本地服务后，即可执行合约操作。", "warm");
  updateControls();
} else {
  request();
}
