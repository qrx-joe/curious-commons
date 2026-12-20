/* Small native-DOM builders. Member content is only assigned as text. */
export const categories = { playtest: '手机试玩', proofread: '短文校对', pitch: '路演反馈', other: '其他' };
export const states = { draft: '草稿', open: '开放认领', claimed: '已认领', pending: '待确认', revision: '待补充',
  reopen: '待重开', completed: '已完成', cancelled: '已取消', closed: '已关闭未确认', removed: '已下架' };
export const reportKinds = { privacy: '隐私或安全', scope: '任务范围不合适', missed: '失约或无法继续', other: '其他' };

export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value == null) continue;
    if (name === 'click') node.addEventListener('click', value);
    else if (name in node && !name.startsWith('aria')) node[name] = value;
    else node.setAttribute(name, value);
  }
  node.append(...children.flat().filter(child => child != null && child !== false));
  return node;
}

export function button(label, click, style = '', props = {}) {
  return el('button', { type: 'button', className: `button ${style}`, click, ...props }, label);
}

export function primary(label) {
  return button(label, null, 'primary', { type: 'submit' });
}

export function input(name, props = {}) {
  return el('input', { name, ...props });
}

export function area(name, props = {}) {
  return el('textarea', { name, rows: 3, ...props });
}

export function select(name, options, value, props = {}) {
  const control = el('select', { name, ...props }, Object.entries(options).map(([key, label]) => el('option', { value: key }, label)));
  control.value = String(value ?? '');
  return control;
}

let fieldId = 0;
export function field(label, control, hint = '') {
  const id = `pilot-field-${++fieldId}`;
  control.id = id;
  if (hint) control.setAttribute('aria-describedby', `${id}-hint`);
  return el('div', { className: 'field' }, el('label', { htmlFor: id }, label), control,
    hint && el('span', { className: 'hint', id: `${id}-hint` }, hint));
}

export function check(label, name, checked = false) {
  return el('label', { className: 'check' }, input(name, { type: 'checkbox', checked, value: '1' }), label);
}

export const actions = (...children) => el('div', { className: 'actions' }, ...children);
export const badge = (label, style = '') => el('span', { className: `badge ${style}` }, label);
export const notice = (message, style = '') => el('p', { className: `notice ${style}`, role: style === 'error' ? 'alert' : 'status' }, message);
export const copy = value => el('p', { className: 'text' }, value);
export const hint = value => el('p', { className: 'hint text' }, value);
export const block = (title, body) => el('div', { className: 'detail-block' }, el('h3', {}, title), body);
export const panel = (title, ...children) => el('section', { className: 'panel stack' }, title && el('h2', {}, title), ...children);
export const fold = (title, ...children) => el('details', { className: 'panel' }, el('summary', {}, title), el('div', { className: 'stack' }, ...children));
export const heading = (title, text, ...children) => el('section', { className: 'page' }, el('h1', {}, title), text && el('p', { className: 'muted' }, text), ...children);
export const empty = (title, text, ...children) => el('section', { className: 'panel empty stack' }, el('h2', {}, title), hint(text), ...children);
export const nonce = () => crypto.randomUUID().replaceAll('-', '');
export const epoch = () => Math.floor(Date.now() / 1000);

export function zone(offset) {
  const sign = offset < 0 ? '−' : '+';
  const minutes = Math.abs(offset);
  return `UTC${sign}${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

export function local(epochSeconds, circle) {
  return epochSeconds == null ? '' : new Date((epochSeconds + circle.utc_offset * 60) * 1000).toISOString().slice(0, 16);
}

export function date(epochSeconds, circle) {
  return epochSeconds == null ? '—' : local(epochSeconds, circle).replace('T', ' ');
}

export function remaining(deadline) {
  const seconds = deadline - epoch();
  if (seconds <= 0) return '已过截止';
  if (seconds < 3600) return `剩 ${Math.ceil(seconds / 60)} 分钟`;
  if (seconds < 86400) return `剩 ${Math.ceil(seconds / 3600)} 小时`;
  return `剩 ${Math.ceil(seconds / 86400)} 天`;
}

export function safeLink(url, label) {
  if (!url) return null;
  let parsed;
  try { parsed = new URL(url); } catch { return null; }
  if (!['https:', 'http:'].includes(parsed.protocol)) return null;
  return el('a', { href: parsed.href, target: '_blank', rel: 'noreferrer noopener' }, label);
}

export function stateBadge(task) {
  return badge(task.expired ? '已过期' : states[task.state], task.expired || ['revision', 'pending', 'reopen'].includes(task.state) ? 'warn' : '');
}

// Retain form fields after a dropped response. The initiating screen owns all subsequent updates.
export async function perform(control, status, command, alive = () => true, onError) {
  if (!control || control.disabled) return;
  control.disabled = true;
  status.replaceChildren(notice('正在处理…'));
  try {
    await command();
    if (alive()) status.replaceChildren();
  } catch (error) {
    if (!alive()) return;
    if (onError?.(error)) return;
    status.replaceChildren(notice(error.message || '操作未完成，请重试。', 'error'));
  } finally {
    control.disabled = false;
  }
}

export function form(fields, action, submit, { rest = [], alive, onError, status = el('div') } = {}) {
  const node = el('form', { className: 'stack' }, ...fields, actions(primary(action), ...rest), status);
  node.addEventListener('submit', event => {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(node));
    perform(event.submitter ?? node.querySelector('[type="submit"]'), status, () => submit(values, node), alive, onError);
  });
  return node;
}
