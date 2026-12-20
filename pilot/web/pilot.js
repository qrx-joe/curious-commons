import { actions, badge, button, el, empty, field, form, hint, input, notice, panel, select, zone } from './ui.js';
import { browse, detail, editor, mine } from './requests.js';
import { admin } from './admin.js';

const content = document.querySelector('#content');
const workspace = document.querySelector('#workspace');
const identity = document.querySelector('#identity');
const navigation = document.querySelector('#navigation');
const context = document.querySelector('#circle-context');
const announcement = document.querySelector('#announcement');

const demoRoles = { a: 'A · 小乔（管理员）', b: 'B · 阿林', c: 'C · 阿周' };
const tabs = { browse: '找小事', publish: '发个请求', mine: '我的', admin: '处理队列' };
let session = { user: null, circles: [] };
let circle, demoRole = '';
let page = { name: 'browse' };
let generation = 0;

function inviteToken() {
  return new URLSearchParams(location.hash.slice(1)).get('invite');
}

async function api(path, data, viewerId) {
  const options = { headers: {}, cache: 'no-store', credentials: 'same-origin' };
  if (viewerId != null) options.headers['X-Pilot-Viewer'] = viewerId;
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
  const active = Boolean(circle && !inviteToken());
  workspace.hidden = !active;
  document.body.classList.toggle('app-page', active);
  identity.replaceChildren();
  navigation.replaceChildren();
  context.replaceChildren();
  if (!session.user) return;

  const signOut = button('退出登录', async () => {
    await changeSession('/api/logout', {}, '已退出登录。');
  }, 'quiet');
  if (session.user.demo) {
    const display = Object.entries(demoRoles).find(([, label]) => label.includes(session.user.name))?.[0];
    const picker = select('demo-role', demoRoles, demoRole || display, { 'aria-label': '切换演示身份' });
    picker.addEventListener('change', () => switchDemo(picker.value));
    identity.append(badge('演示环境', 'warn'), picker, signOut);
  } else {
    identity.append(el('span', {}, session.user.name), signOut);
  }
  if (!active) return;
  if (session.circles.length > 1) {
    const picker = select('circle', Object.fromEntries(session.circles.map(item => [item.id, item.name])), circle.id, { 'aria-label': '当前圈子' });
    picker.addEventListener('change', () => {
      circle = session.circles.find(item => item.id === Number(picker.value));
      go('browse');
    });
    context.append(picker);
  } else {
    context.append(el('strong', {}, circle.name));
  }
  context.append(badge(`${circle.role === 'admin' ? '管理员' : '成员'} · 私密`, 'neutral'));
  if (circle.ended_at != null) context.append(badge('试点已结束', 'warn'));

  const current = page.name === 'task' ? page.from?.name || 'browse' : page.name === 'edit' ? 'publish' : page.name;
  for (const [name, label] of Object.entries(tabs)) {
    if (name === 'admin' && circle.role !== 'admin') continue;
    navigation.append(button(label, () => go(name), '', { 'aria-current': current === name ? 'page' : null }));
  }
}

function go(name, params = {}, message = '') {
  page = { name, ...params };
  return render({ message, focus: true });
}

// Invalidate pending screens before rotating a cookie. Stale responses never repaint private content.
async function changeSession(path, data, message) {
  const token = ++generation;
  session = { demo_server: session.demo_server, user: null, circles: [] };
  circle = undefined;
  showShell();
  content.replaceChildren(notice('正在切换账号…'));
  try {
    await api(path, data);
    if (token === generation) await start(message);
  } catch (error) {
    if (token !== generation) return;
    content.replaceChildren(empty('账号切换尚未确认', error.message,
      actions(button('重试切换', () => changeSession(path, data, message), 'primary'), button('重新读取会话', () => start()))));
  }
}

function switchDemo(role) {
  demoRole = role;
  return changeSession('/api/demo', { role }, `当前身份为 ${demoRoles[role]}。`);
}

function showAuth(message) {
  const token = inviteToken();
  const cover = el('section', { className: 'auth-cover' }, el('h1', {}, '小事，互相搭把手。'),
    el('p', {}, '在熟悉的圈子里，发一个十几分钟就能帮上的请求。'));
  let entry;
  if (session.demo_server) {
    const links = Object.entries(demoRoles).map(([role, label]) => button(label, () => switchDemo(role), role === 'a' ? 'primary' : ''));
    entry = panel('选择演示身份', hint('从 A 开始发布，再切到 B 或 C 认领和交付。演示记录保存在本机。'), actions(...links));
  } else if (session.user && !token) {
    entry = panel('等待加入圈子', hint('打开管理员提供的有效邀请链接，就能加入并看到圈内请求。'));
  } else {
    const username = field('账号', input('username', { required: true, minLength: 3, maxLength: 32, autocomplete: 'username', autocapitalize: 'none' }));
    const password = field('口令', input('password', { required: true, type: 'password', minLength: 12, maxLength: 128,
      autocomplete: token ? 'new-password' : 'current-password' }));
    const logIn = form([username, password], '登录', async values => {
      setSession(await api('/api/login', values));
      go('browse', {}, '已登录。');
    });
    if (token) {
      const inviteFields = session.user ? [] : [field('圈内昵称', input('name', { required: true, maxLength: 32, autocomplete: 'nickname' })),
        field('新账号', input('username', { required: true, minLength: 3, maxLength: 32, autocomplete: 'username', autocapitalize: 'none' })),
        field('新口令', input('password', { required: true, type: 'password', minLength: 12, maxLength: 128, autocomplete: 'new-password' }), '至少 12 个字符')];
      const join = form(inviteFields, session.user ? '接受邀请' : '创建账号并加入', async values => {
        const result = await api('/api/invites/redeem', { ...values, token });
        history.replaceState(null, '', location.pathname + location.search);
        setSession(result, result.joined);
        go('browse', {}, '已加入圈子。');
      });
      const cancel = button('暂不加入', () => { history.replaceState(null, '', location.pathname + location.search); go('browse'); }, 'quiet');
      const existing = !session.user && el('details', {}, el('summary', {}, '已有账号？先登录'), logIn);
      entry = panel('收到一份圈子邀请', session.user && hint(`使用 ${session.user.name} 加入。`), join, existing, actions(cancel));
    } else {
      entry = panel('登录私密圈子', hint('第一次加入请使用圈子管理员提供的有效邀请链接。'), logIn);
    }
  }
  content.replaceChildren(message && notice(message) || '', el('div', { className: 'auth-layout' }, cover, entry));
}

async function render({ message = '', focus = false } = {}) {
  const token = ++generation;
  const current = page;
  const selected = circle;
  const viewer = session.user;
  const alive = () => token === generation;
  showShell();
  if (!selected || inviteToken()) {
    content.setAttribute('aria-busy', 'false');
    showAuth(message);
    if (focus) content.focus();
    return;
  }
  const refresh = text => go(current.name, current, text);
  const endpoint = async (path, data) => {
    const result = await api(`/api/circles/${selected.id}${path}`, data, viewer.id);
    if (!alive()) throw new Error('页面已切换。');
    return result;
  };
  const screen = { ...current, circle: selected, viewer, api: endpoint, alive, go, refresh, zone: zone(selected.utc_offset),
    open: id => go('task', { id, from: current }),
    back: () => go(current.from?.name || 'browse', current.from || {}),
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
    const screens = { browse, publish: editor, edit: editor, mine, task: detail, admin };
    const body = await screens[current.name](screen);
    if (!alive()) return;
    content.replaceChildren(message ? notice(message) : '', body);
    if (message) announcement.textContent = message;
  } catch (error) {
    if (!alive() || screen.conflict(error)) return;
    content.replaceChildren(empty('暂时打不开这一页', error.message, actions(button('重试加载', () => refresh(), 'primary'))));
  } finally {
    if (alive()) {
      content.setAttribute('aria-busy', 'false');
      if (focus) content.querySelector('h1')?.setAttribute('tabindex', '-1');
      if (focus) (content.querySelector('h1') || content).focus();
    }
  }
}

async function start(message = '') {
  const token = ++generation;
  content.setAttribute('aria-busy', 'true');
  try {
    const data = await api('/api/me');
    if (token !== generation) return;
    setSession(data);
    const role = Object.entries(demoRoles).find(([, label]) => label.includes(session.user?.name || '\u0000'))?.[0];
    demoRole = role || '';
    return go('browse', {}, message);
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
window.addEventListener('pageshow', event => { if (event.persisted) start(); });
start();
