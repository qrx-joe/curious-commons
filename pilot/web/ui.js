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

const iconPaths = {
  sprout: 'M12 22V12M12 16C5 16 3 12 3 7c5 0 9 2 9 9ZM12 12c0-6 4-9 9-9 0 5-3 9-9 9Z',
  compass: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20ZM16 8l-2.5 5.5L8 16l2.5-5.5L16 8Z',
  plus: 'M12 5v14M5 12h14',
  person: 'M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2m12-14a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z',
  wallet: 'M20 8V6a2 2 0 0 0-2-2H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H5a2 2 0 0 1-2-2V6m18 6h-5a2 2 0 0 0 0 4h5',
  inbox: 'M8 6h-3l-3 7v7h20v-7l-3-7h-3M2 13h5l2 3h6l2-3h5M9 3h6M12 3v7',
  lock: 'M6 10h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2Zm2 0V7a4 4 0 0 1 8 0v3m-4 5v2',
  arrow: 'M5 12h14m-6-6 6 6-6 6',
  back: 'M19 12H5m6-6-6 6 6 6',
  chevron: 'm9 6 6 6-6 6',
  playtest: 'M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Zm3 17h2',
  proofread: 'M5 3h10l4 4v14H5V3Zm9 0v5h5M8 12h8m-8 4h6',
  pitch: 'M12 14a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v5a3 3 0 0 0 3 3Zm-6-3a6 6 0 0 0 12 0m-6 6v4m-3 0h6',
  other: 'M5 12h.01M12 12h.01M19 12h.01',
  clock: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Zm0-16v6l4 2',
  calendar: 'M4 5h16v16H4V5Zm0 5h16M8 3v4m8-4v4',
  check: 'm5 12 4 4L19 6',
};

export function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  path.setAttribute('d', iconPaths[name]);
  svg.append(path);
  return svg;
}

export function commonsArt() {
  return el('img', { className: 'commons-art', src: '/commons-table.webp', alt: '', width: 1536, height: 1024 });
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
