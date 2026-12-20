import { actions, badge, button, commonsArt, el, empty, field, form, heading, hint, icon, input, notice, panel, safeLink, select, zone } from './ui.js';
import { browse, detail, editor, mine } from './requests.js';
import { admin } from './admin.js';

const content = document.querySelector('#content');
const workspace = document.querySelector('#workspace');
const identity = document.querySelector('#identity');
const navigation = document.querySelector('#navigation');
const context = document.querySelector('#circle-context');
const announcement = document.querySelector('#announcement');
const locationLabel = document.querySelector('#location');
document.querySelector('.brand-mark').append(icon('sprout'));

const demoRoles = { a: 'A · 小乔（管理员）', b: 'B · 阿林', c: 'C · 阿周' };
const tabs = { browse: '找小事', publish: '发个请求', mine: '我的', wallet: '钱包', admin: '处理队列' };
const tabIcons = { browse: 'compass', publish: 'plus', mine: 'person', wallet: 'wallet', admin: 'inbox' };
let session = { user: null, circles: [] };
let circle, demoRole = '';
let walletStage = 'disconnected';
let page = { name: 'browse' };
let generation = 0;
let canLeave = () => true;

function inviteToken() {
  return new URLSearchParams(location.hash.slice(1)).get('invite');
}

async function api(path, data, headers = {}) {
  const options = { headers, cache: 'no-store', credentials: 'same-origin' };
  if (data !== undefined) {
    options.method = 'POST';
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(data);
  }
  let result, response;
  try {
    response = await fetch(path, options);
    result = await response.json();
  } catch {
    throw new Error('连接暂时中断。检查连接后可直接重试。');
  }
  if (!response.ok) {
    const error = new Error(result.message || '服务暂时不可用，请稍后重试。');
    error.code = result.error;
    error.status = response.status;
    throw error;
  }
  return result;
}

function setSession(data, preferred = circle?.id) {
  session = { ...session, ...data };
  circle = session.circles.find(item => item.id === preferred) ?? session.circles[0];
}

function showShell() {
  const active = Boolean(circle && inviteToken() === null);
  workspace.hidden = !active;
  document.body.classList.toggle('app-page', active);
  document.body.classList.toggle('demo-page', active && session.user.demo);
  identity.replaceChildren();
  navigation.replaceChildren();
  context.replaceChildren();
  locationLabel.replaceChildren();
  if (!session.user) return;

  const signOut = button('退出登录', async () => {
    if (canLeave()) await changeSession('/api/logout', {}, '已退出登录。');
  }, 'quiet');
  if (session.user.demo) {
    const roles = Object.entries(demoRoles).map(([role, label]) => button(label.split('（')[0], () => switchDemo(role), '', {
      'aria-label': label, 'aria-pressed': String(role === demoRole),
    }));
    identity.append(el('div', { className: 'demo-roles', role: 'group', 'aria-label': '切换演示身份' }, ...roles), signOut);
  } else {
    identity.append(el('span', { className: 'account-name' }, icon('person'), session.user.name), signOut);
  }
  if (!active) return;
  let circleName;
  if (session.circles.length > 1) {
    const picker = select('circle', Object.fromEntries(session.circles.map(item => [item.id, item.name])), circle.id, { 'aria-label': '当前圈子' });
    picker.addEventListener('change', () => {
      if (!canLeave()) { picker.value = circle.id; return; }
      circle = session.circles.find(item => item.id === Number(picker.value));
      walletStage = 'disconnected';
      go('browse');
    });
    circleName = picker;
  } else {
    circleName = el('strong', {}, circle.name);
  }
  context.append(el('span', { className: 'circle-icon' }, icon('lock')),
    el('div', { className: 'circle-name' }, circleName, el('small', {}, `私密圈子 · ${circle.role === 'admin' ? '管理员' : '成员'}`)));
  if (session.user.demo) context.append(badge('演示环境', 'warn'));
  if (circle.ended_at != null) context.append(badge('试点已结束', 'warn'));

  const current = page.name === 'task' ? page.from?.name || 'browse' : page.name === 'edit' ? 'publish' : page.name;
  locationLabel.append(el('span', {}, '圈子'), icon('chevron'), el('strong', {}, tabs[current]));
  for (const [name, label] of Object.entries(tabs)) {
    if (name === 'admin' && circle.role !== 'admin') continue;
    if (name === 'wallet' && !session.user.demo) continue;
    navigation.append(button([icon(tabIcons[name]), el('span', {}, label)], () => { if (canLeave()) go(name); }, '',
      { 'aria-current': current === name ? 'page' : null }));
  }
}

function go(name, params = {}, message = '', target = '') {
  page = { ...params, name };
  return render({ message, focus: true, target });
}

// Invalidate pending screens before rotating a cookie. Stale responses never repaint private content.
async function changeSession(path, data, message, resume) {
  const token = ++generation;
  canLeave = () => true;
  walletStage = 'disconnected';
  session = { demo_server: session.demo_server, user: null, circles: [] };
  circle = undefined;
  showShell();
  content.setAttribute('aria-busy', 'true');
  content.replaceChildren(notice('正在切换身份…'));
  try {
    const result = await api(path, data);
    if (token !== generation) return;
    if (path === '/api/demo') {
      setSession(result, resume?.circleId);
      announcement.textContent = message;
      return finishSession('', resume);
    }
    finishSession(message, resume);
  } catch (error) {
    if (token !== generation) return;
    content.setAttribute('aria-busy', 'false');
    content.replaceChildren(empty('账号切换尚未确认', error.message,
      actions(button('重试切换', () => changeSession(path, data, message, resume), 'primary'),
        button('重新读取会话', () => start('', resume)))));
  }
}

function switchDemo(role) {
  if ((session.user && demoRole === role) || !canLeave()) return;
  const resume = page.name === 'task' ? { circleId: circle?.id, id: page.id } : undefined;
  demoRole = role;
  return changeSession('/api/demo', { role }, `已切换到 ${demoRoles[role]}。`, resume);
}

function showAuth(message, token, invalid, alive) {
  const cover = el('section', { className: 'auth-cover' },
    el('p', { className: 'cover-label' }, icon('lock'), '私密互助'),
    el('h1', {}, '小事，互相', el('br'), '搭把手。'),
    el('p', { className: 'auth-intro' }, '在熟悉的圈子里，发一个十几分钟就能帮上的请求。'), commonsArt());
  let entry;
  const leaveInvite = session.user ? (circle ? '返回圈子' : '关闭邀请') : '返回登录';
  const cancel = button(leaveInvite, () => {
    history.replaceState(null, '', location.pathname + location.search);
    go('browse');
  }, 'quiet');
  if (invalid) {
    entry = panel('无法使用这份邀请', hint(invalid), actions(cancel));
  } else if (session.demo_server) {
    const links = Object.entries(demoRoles).map(([role, label]) => button([
      el('span', { className: `role-avatar role-${role}`, 'aria-hidden': 'true' }, role.toUpperCase()),
      el('span', { className: 'role-label' }, label.slice(4)), icon('arrow'),
    ], () => switchDemo(role), 'role-choice', { 'aria-label': label }));
    entry = panel('选择演示身份', hint('从 A 开始发布，再切到 B 或 C 认领和交付。演示记录保存在本机。'),
      el('div', { className: 'role-list' }, links));
  } else if (session.user && token === null) {
    entry = panel('等待加入圈子', hint('打开管理员提供的有效邀请链接，就能加入并看到圈内请求。'));
  } else {
    const username = input('username', { required: true, minLength: 3, maxLength: 32, autocomplete: 'username', autocapitalize: 'none' });
    const password = input('password', { required: true, type: 'password', minLength: 12, maxLength: 128, autocomplete: 'current-password' });
    const logIn = form([field('账号', username), field('口令', password)], '登录', async values => {
      const result = await api('/api/login', values);
      if (!alive()) return;
      setSession(result);
      go('browse', {}, '已登录。');
    }, { alive });
    if (token !== null) {
      const existing = !session.user && el('details', {}, el('summary', {}, '已有账号？先登录'), logIn);
      const inviteFields = session.user ? [] : [field('圈内昵称', input('name', { required: true, maxLength: 32, autocomplete: 'nickname' })),
        field('新账号', input('username', { required: true, minLength: 3, maxLength: 32, autocomplete: 'username', autocapitalize: 'none',
          pattern: '[A-Za-z0-9_.\\-]{3,32}' }), '3–32 位字母、数字、点、下划线或连字符'),
        field('新口令', input('password', { required: true, type: 'password', minLength: 12, maxLength: 128, autocomplete: 'new-password' }), '至少 12 个字符')];
      const join = form(inviteFields, session.user ? '接受邀请' : '创建账号并加入', async values => {
        const result = await api('/api/invites/redeem', { ...values, token });
        if (!alive()) return;
        history.replaceState(null, '', location.pathname + location.search);
        setSession(result, result.joined);
        go('browse', {}, '已加入圈子。');
      }, { alive, onError: error => {
        if (error.code === 'invalid_invite') {
          render({ focus: true });
          return true;
        }
        if (error.code === 'account_exists' && existing) {
          existing.open = true;
          username.focus();
        }
        return false;
      } });
      entry = panel('加入私密圈子', session.user ? hint(`使用「${session.user.name}」加入。`) : hint('为这个工作台创建账号，加入后才能查看圈内请求。'),
        join, existing, actions(cancel));
    } else {
      entry = panel('登录私密圈子', hint('第一次加入请使用圈子管理员提供的有效邀请链接。'), logIn);
    }
  }
  const title = entry.querySelector('h2');
  title.tabIndex = -1;
  content.replaceChildren(message && notice(message) || '', el('div', { className: 'auth-layout' }, cover, entry));
  return title;
}

function walletLedger(screen) {
  const readings = el('div', { className: 'stack', 'aria-live': 'polite' }, hint('正在读取积分…'));
  const refresh = button('刷新积分', load, 'quiet', { id: 'wallet-refresh' });

  async function load() {
    if (refresh.disabled || !screen.alive()) return;
    refresh.disabled = true;
    readings.setAttribute('aria-busy', 'true');
    try {
      const { balance, receipts, board_url: boardUrl } = await screen.api('/wallet');
      readings.replaceChildren(
        el('div', { className: 'wallet-balance' }, el('span', {}, '可用余额'), el('strong', {}, `${balance} 分`)),
        safeLink(boardUrl, '打开 FavorBoard 任务板（新标签页）'),
        el('div', { className: 'stack wallet-receipts' }, el('h3', {}, '任务到账记录'), receipts.length
          ? el('ul', { className: 'wallet-receipt-list' }, receipts.map(receipt =>
            el('li', {}, el('span', {}, `#${receipt.task} ${receipt.title}`), el('strong', {}, `+${receipt.reward} 分`))))
          : hint('完成并结算的任务报酬会显示在这里。')));
    } catch (error) {
      if (screen.alive() && !screen.conflict(error)) readings.replaceChildren(notice(error.message, 'error'));
    } finally {
      refresh.disabled = false;
      readings.setAttribute('aria-busy', 'false');
    }
  }

  load();
  return panel(null, el('div', { className: 'toolbar' }, el('h2', {}, 'FavorBoard 积分'), refresh), readings);
}

function wallet(screen) {
  const connected = walletStage !== 'disconnected';
  const signed = walletStage === 'signed';
  const account = `${demoRole.toUpperCase()} · ${screen.viewer.name}`;
  const dialog = el('dialog', { className: 'panel wallet-dialog',
    'aria-labelledby': 'wallet-dialog-title', 'aria-describedby': 'wallet-dialog-description' });

  function requestApproval({ title, description, message, label, stage, done, focus }) {
    const approve = button(label, () => {
      dialog.close();
      if (!screen.alive()) return;
      walletStage = stage;
      screen.refresh(done, focus);
    }, 'primary');
    const cancel = button('取消', () => dialog.close(), '', { autofocus: true });
    dialog.replaceChildren(el('div', { className: 'stack' },
      el('h2', { id: 'wallet-dialog-title' }, title), el('p', { id: 'wallet-dialog-description' }, description),
      hint(`演示账户 ${account}`),
      message && el('blockquote', { className: 'wallet-message' }, message), actions(cancel, approve)));
    dialog.showModal();
  }

  const connect = button('连接演示钱包', () => requestApproval({
    title: '连接演示钱包', description: '允许好奇公社读取当前演示账户的 FavorBoard 积分。',
    label: '允许连接', stage: 'connected', done: '演示钱包已连接。', focus: 'wallet-sign',
  }), 'primary', { id: 'wallet-connect', 'aria-haspopup': 'dialog' });
  const sign = button('模拟签名', () => requestApproval({
    title: '签名授权', description: '请核对账户和消息，再决定是否签名。', message: '我正在好奇公社体验钱包签名。',
    label: '确认模拟签名', stage: 'signed', done: '模拟签名已授权。', focus: 'wallet-disconnect',
  }), 'primary', { id: 'wallet-sign', 'aria-haspopup': 'dialog' });
  const disconnect = button('断开连接', () => {
    walletStage = 'disconnected';
    screen.refresh('演示钱包已断开。', 'wallet-connect');
  }, '', { id: 'wallet-disconnect' });

  return el('div', { className: 'stack wallet-page' },
    heading('演示钱包', '连接和签名均在当前浏览器标签页模拟。'),
    panel(null, el('div', { className: 'wallet-header' },
      el('span', { className: 'wallet-icon' }, icon('wallet')), el('h2', {}, '钱包状态'),
      badge(connected ? '已连接' : '未连接', connected ? '' : 'neutral')),
    connected && el('dl', { className: 'wallet-details' },
      el('div', {}, el('dt', {}, '演示账户'), el('dd', {}, account)),
      el('div', {}, el('dt', {}, '签名授权'), el('dd', {}, signed ? '已授权' : '未授权'))),
    actions(!connected && connect, connected && !signed && sign, connected && disconnect)),
    connected && walletLedger(screen), dialog);
}

async function render({ message = '', focus = false, target = '' } = {}) {
  const token = ++generation;
  const current = page;
  const invite = inviteToken();
  const selected = circle;
  const viewer = session.user;
  const alive = () => token === generation;
  canLeave = () => true;
  if (current.name !== 'task' && history.state?.pilotTask) history.replaceState(null, '');
  showShell();
  if (!selected || invite !== null) {
    content.setAttribute('aria-busy', 'true');
    let invalid = '';
    try {
      if (invite !== null) {
        if (!/^[A-Za-z0-9_-]{43}$/.test(invite)) invalid = '邀请链接不完整，请向管理员索取完整链接。';
        else {
          content.replaceChildren(notice('正在核验邀请…'));
          await api('/api/invites/status', undefined, { 'X-Pilot-Invite': invite });
        }
      }
    } catch (error) {
      if (!alive()) return;
      if (['invalid_invite', 'demo_only'].includes(error.code)) invalid = error.message;
      else {
        content.replaceChildren(empty('暂时无法核验邀请', error.message, actions(button('重试核验', () => render({ focus: true }), 'primary'))));
        content.setAttribute('aria-busy', 'false');
        content.focus();
        return;
      }
    }
    if (alive()) {
      const heading = showAuth(message, invite, invalid, alive);
      content.setAttribute('aria-busy', 'false');
      if (focus) heading.focus();
    }
    return;
  }
  if (current.name === 'wallet' && !viewer.demo) return go('browse');
  const refresh = (text, focusTarget) => go(current.name, current, text, focusTarget);
  const endpoint = async (path, data) => {
    const result = await api(`/api/circles/${selected.id}${path}`, data, { 'X-Pilot-Viewer': viewer.id });
    if (!alive()) throw new Error('页面已切换。');
    return result;
  };
  const screen = { ...current, circle: selected, viewer, api: endpoint, alive, go, refresh, zone: zone(selected.utc_offset),
    rewardTasks: Boolean(session.reward_tasks && viewer.demo),
    open: id => go('task', { id, from: current }),
    back: () => { if (canLeave()) go(current.from?.name || 'browse', current.from || {}); },
    protect: guard => { if (alive()) canLeave = guard; },
    recheck: start,
    conflict: error => {
      if (['login_required', 'circle_access', 'viewer_changed', 'admin_only'].includes(error.code)) {
        start(error.message);
        return true;
      }
      return false;
    } };
  content.setAttribute('aria-busy', 'true');
  content.replaceChildren(el('p', { className: 'muted' }, '正在读取圈子…'));
  try {
    const screens = { browse, publish: editor, edit: editor, mine, task: detail, wallet, admin };
    const body = await screens[current.name](screen);
    if (!alive()) return;
    if (current.name === 'task') history.replaceState({ pilotTask: { circleId: selected.id, id: current.id } }, '');
    content.replaceChildren(message ? notice(message) : '', body);
    if (message) announcement.textContent = message;
  } catch (error) {
    if (!alive() || screen.conflict(error)) return;
    if (current.resume && error.status === 404) {
      return go('browse', {}, [message, '这个身份看不到刚才的事项。'].filter(Boolean).join(' '));
    }
    content.replaceChildren(empty('暂时打不开这一页', error.message, actions(button('重试加载', () => refresh(), 'primary'))));
  } finally {
    if (alive()) {
      content.setAttribute('aria-busy', 'false');
      if (focus) {
        const heading = (target && content.querySelector(`#${target}`)) || content.querySelector('h1, h2') || content;
        if (heading.tabIndex < 0) heading.tabIndex = -1;
        heading.focus();
      }
    }
  }
}

function finishSession(message, resume) {
  demoRole = Object.entries(demoRoles).find(([, label]) => label.includes(session.user?.name || '\u0000'))?.[0] || '';
  if (resume?.id && circle?.id === resume.circleId && inviteToken() === null) {
    return go('task', { id: resume.id, resume: true }, message);
  }
  return go('browse', {}, message);
}

async function start(message = '', resume) {
  const token = ++generation;
  walletStage = 'disconnected';
  content.setAttribute('aria-busy', 'true');
  content.replaceChildren(notice('正在读取账号…'));
  if (inviteToken() !== null) showShell();
  try {
    const data = await api('/api/me');
    if (token !== generation) return;
    setSession(data, resume?.circleId);
    return finishSession(message, resume);
  } catch (error) {
    if (token !== generation) return;
    session = { user: null, circles: [] };
    circle = undefined;
    showShell();
    content.setAttribute('aria-busy', 'false');
    content.replaceChildren(empty('连接不上好奇公社', error.message, actions(button('重试连接', () => start(), 'primary'))));
  }
}

window.addEventListener('hashchange', event => {
  const previous = new URLSearchParams(new URL(event.oldURL).hash.slice(1)).get('invite');
  if (inviteToken() !== previous) start();
});
window.addEventListener('pageshow', event => { if (event.persisted) start('', history.state?.pilotTask); });
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) content.querySelector('#wallet-refresh')?.click();
});
start('', history.state?.pilotTask);
