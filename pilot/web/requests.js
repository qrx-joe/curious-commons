import { actions, area, badge, block, button, categories, check, copy, date, el, empty, epoch, field, fold, form, heading,
  hint, input, local, nonce, notice, panel, perform, remaining, reportKinds, safeLink, select, stateBadge } from './ui.js';

const templates = {
  playtest: { title: '用手机试一下一个关键路径', outcome: '用一台手机走完一个指定路径，写下在哪里卡住。',
    criteria: '给出一个卡点和一条优先修改建议。', minutes: 15 },
  proofread: { title: '帮我校对一段短文', outcome: '阅读一段不超过 200 字、可分享的文案。',
    criteria: '指出两处可以改进的地方，每处给一个修改建议。', minutes: 10 },
  pitch: { title: '听我讲一段三分钟路演', outcome: '看一段可分享的三分钟录屏，判断能否理解用途。',
    criteria: '写下你理解的用途，以及一个没听明白的点。', minutes: 20 },
};

function taskCard(screen, task, next) {
  const meta = task.minutes && el('div', { className: 'meta' }, `${task.minutes} 分钟`, task.deadline && `· ${date(task.deadline, screen.circle)}`,
    task.state === 'open' && task.deadline && `· ${remaining(task.deadline)}`);
  return el('article', { className: 'panel card' },
    el('div', { className: 'row' }, stateBadge(task), task.category && badge(categories[task.category], 'neutral'), task.demo && badge('演示', 'warn')),
    el('h3', {}, button(task.title || '未命名草稿', () => screen.open(task.id), 'card-title')),
    task.outcome && copy(task.outcome), meta, next && hint(next));
}

export async function browse(screen) {
  const tab = screen.mode === 'offers' ? 'offers' : 'tasks';
  // Filters replace this view instance so fast repeated changes cannot publish stale results.
  const switches = el('div', { className: 'switch', 'aria-label': '浏览内容' },
    button('求助请求', () => screen.go('browse', { mode: 'tasks' }), '', { 'aria-pressed': String(tab === 'tasks') }),
    button('我能帮什么', () => screen.go('browse', { mode: 'offers' }), '', { 'aria-pressed': String(tab === 'offers') }));
  const header = el('section', { className: 'page hero' }, el('p', { className: 'eyebrow' }, '圈内互助'),
    el('h1', {}, '找一件能搭把手的小事'), el('p', { className: 'muted' }, '试玩一段流程、校对一小段话，或听完三分钟路演。'),
    screen.circle.ended_at == null && button('发个请求', () => screen.go('publish')));
  let control, body;
  if (tab === 'tasks') {
    control = check('只看可认领', 'available', Boolean(screen.only));
    control.addEventListener('change', event => screen.go('browse', { only: event.target.checked }));
    const { tasks } = await screen.api(`/tasks${screen.only ? '?available=1' : ''}`);
    body = tasks.length ? el('div', { className: 'grid two' }, tasks.map(task => taskCard(screen, task)))
      : empty(screen.only ? '暂时没有你能认领的请求' : '圈里还没有开放请求',
        '示例 · 帮我用手机走一遍注册页，写下一个卡点和一条最优先的修改建议。',
        actions(screen.only ? button('查看全部请求', () => screen.go('browse')) : screen.circle.ended_at == null && button('写个求助', () => screen.go('publish'))));
  } else {
    const category = screen.category || '';
    const picker = select('category', { '': '全部分类', ...categories }, category);
    control = field('帮忙分类', picker);
    picker.addEventListener('change', () => screen.go('browse', { mode: 'offers', category: picker.value }));
    const { offers, own } = await screen.api(`/offers${category ? `?category=${encodeURIComponent(category)}` : ''}`);
    const cards = offers.map(offer => el('article', { className: 'panel card' }, el('div', { className: 'row' }, badge(categories[offer.category]), hint(offer.name)),
      el('h3', { className: 'text' }, offer.direction), copy(offer.boundary), hint(`有效期至 ${date(offer.expires, screen.circle)}`),
      actions(button('带着这项能力写个请求', () => screen.go('publish', { category: offer.category })))));
    body = el('div', { className: 'stack' },
      screen.circle.ended_at == null && offerEditor(screen, own),
      cards.length ? el('div', { className: 'grid two' }, cards)
        : empty('这个分类目前没有供给卡', '你可以直接发求助，也可以留一张自己能帮忙的卡。'));
  }
  return el('div', { className: 'stack' }, header, el('div', { className: 'toolbar' }, switches, control), body);
}

function offerEditor(screen, own) {
  const status = el('div');
  const key = nonce();
  const active = own?.state === 'active' && own.expires > epoch();
  const change = (state, label) => button(label, event => perform(event.currentTarget, status, async () => {
    await screen.api('/offers/status', { state });
    screen.refresh(state === 'paused' ? '供给卡已暂停。' : '供给卡已撤下。');
  }, screen.alive, screen.conflict), 'quiet');
  const editor = form([
    field('分类', select('category', categories, own?.category || 'playtest')),
    field('我能帮忙的方向', input('direction', { value: own?.direction || '', maxLength: 120, required: true })),
    field('我能帮到的边界', area('boundary', { value: own?.boundary || '', maxLength: 240, required: true }), '例如只走一个路径，使用自己的手机。'),
    field('有效天数', input('days', { type: 'number', value: 7, min: 1, max: 366, required: true })),
  ], '保存并展示供给卡', async data => {
    await screen.api('/offers/mine', { ...data, days: Number(data.days), request_key: key });
    screen.refresh('你的供给卡已更新。');
  }, { alive: screen.alive, onError: screen.conflict, status,
    rest: [active && change('paused', '暂停'), own && own.state !== 'withdrawn' && change('withdrawn', '撤下')] });
  const state = active ? `展示中，到 ${date(own.expires, screen.circle)} 截止` : own?.state === 'paused' ? '已暂停' : own?.state === 'withdrawn' ? '已撤下' : own ? '已到期' : '';
  return fold(state ? `我的供给卡 · ${state}` : '设置我的供给卡', hint('同圈成员可以参考你能帮的方向。任何满足规则的成员仍可自由认领请求。'), editor);
}

export async function editor(screen) {
  if (screen.circle.ended_at != null) return empty('这个圈子的试点已结束', '你仍可在「我的」查阅自己的记录。', actions(button('查看我的事项', () => screen.go('mine'))));
  const task = screen.name === 'edit' ? (await screen.api(`/tasks/${screen.id}`)).task : null;
  if (task && (!task.own || !['draft', 'open'].includes(task.state))) {
    return empty('目前无法编辑这件小事', '请打开详情确认当前状态。', actions(button('回到任务详情', () => screen.go('task', { id: task.id, from: screen.from }))));
  }
  const editorTitle = task?.state === 'open' ? '修订请求' : '发个请求';
  const body = el('div', { className: 'stack' });
  const preview = el('section', { className: 'panel stack', hidden: true });
  const key = nonce();
  const status = el('div');
  const title = input('title', { value: task?.title || '', required: true, maxLength: 120 });
  const outcome = area('outcome', { value: task?.outcome || '', required: true, maxLength: 480 });
  const criteria = area('criteria', { value: task?.criteria || '', required: true, maxLength: 480 });
  const minutes = select('minutes', { '': '选择预计耗时', 10: '10 分钟', 15: '15 分钟', 20: '20 分钟' }, task?.minutes || '', { required: true });
  const category = select('category', categories, task?.category || screen.category || 'other');
  const deadline = input('deadline', { type: 'datetime-local', value: local(task?.deadline, screen.circle), required: true });
  const privateLink = input('private_link', { type: 'url', value: task?.private_link || '', maxLength: 1000 });
  const getData = () => ({ title: title.value, outcome: outcome.value, criteria: criteria.value,
    minutes: minutes.value ? Number(minutes.value) : null, category: category.value, deadline: deadline.value,
    private_link: privateLink.value, source: task?.publish_source || 'self', in_event: Boolean(task?.in_event), request_key: key });
  const save = async (data, intent) => {
    const result = await screen.api(task ? `/tasks/${task.id}/edit` : '/tasks', { ...data, intent, ...(task && { version: task.version }) });
    const published = result.task.state === 'open';
    screen.go('task', { id: result.task.id, from: { name: 'mine' } }, published ? '请求已发布到圈内。' : '草稿已保存，只有你能看到。');
  };
  const editorError = error => {
    if (screen.conflict(error)) return true;
    if (!['version_changed', 'task_locked'].includes(error.code)) return false;
    const errorBox = preview.hidden ? status : preview.querySelector('[data-preview-status]');
    errorBox.replaceChildren(notice(error.message, 'error'), actions(button('查看最新详情', () => screen.go('task', { id: task.id, from: { name: 'mine' } }))));
    return true;
  };

  function applyTemplate(name) {
    if ([title.value, outcome.value, criteria.value].some(value => value.trim()) && !window.confirm('采用这个模板会替换当前标题、结果和验收方式。继续吗？')) return;
    const template = templates[name];
    title.value = template?.title || '';
    outcome.value = template?.outcome || '';
    criteria.value = template?.criteria || '';
    minutes.value = template?.minutes || '';
    category.value = name || screen.category || 'other';
    title.focus();
  }

  const saveDraft = button('保存草稿', event => {
    if (!privateLink.reportValidity() || deadline.validity.badInput && !deadline.reportValidity()) return;
    perform(event.currentTarget, status, () => save(getData(), 'draft'), screen.alive, editorError);
  });
  const editorForm = el('form', { className: 'stack' }, field('标题', title, '一句话写清要帮什么。'),
    field('希望得到什么', outcome), field('怎么验收', criteria),
    el('div', { className: 'grid two' }, field('预计耗时', minutes), field(`希望完成前 · ${screen.zone}`, deadline)),
    field('任务分类', category), field('私密资料链接（选填）', privateLink, '只有你和当前认领者能看到。请使用可合法分享的资料。'),
    hint('请勿提交个人隐私、真实凭据或需要转账的请求。'),
    actions(button('预览', null, 'primary', { type: 'submit' }), task?.state !== 'open' && saveDraft), status);
  editorForm.addEventListener('submit', event => {
    event.preventDefault();
    const data = getData();
    const result = el('div', { 'data-preview-status': '' });
    const back = button('返回编辑', () => {
      preview.hidden = true;
      body.hidden = false;
      editorForm.querySelector('[type="submit"]').focus();
    });
    const submit = button(task?.state === 'open' ? '确认保存修订' : '确认发布', click => {
      perform(click.currentTarget, result, () => save(data, 'publish'), screen.alive, editorError);
    }, 'primary');
    preview.replaceChildren(el('h2', { tabIndex: -1 }, '发布前预览'), el('div', { className: 'row' }, badge(categories[data.category]), badge(`${data.minutes} 分钟`, 'neutral')),
      el('h3', { className: 'text' }, data.title), block('希望得到什么', copy(data.outcome)), block('怎么验收', copy(data.criteria)),
      hint(`截止于 ${data.deadline.replace('T', ' ')} · ${screen.zone}`),
      data.private_link ? notice('包含私密资料链接。圈内摘要不会展示链接。') : '', actions(submit, back), result);
    body.hidden = true;
    preview.hidden = false;
    preview.querySelector('h2').focus();
  });
  const presets = actions(...Object.entries(templates).map(([name]) => button(categories[name], () => applyTemplate(name))), button('空白', () => applyTemplate(''), 'quiet'));
  body.append(!task && panel('从一个模板开始', presets), panel(task ? '编辑内容' : '写清这件小事', editorForm));
  return el('div', { className: 'stack' }, heading(editorTitle, screen.category ? `已选「${categories[screen.category]}」分类。请求向同圈成员开放。` : '给圈友一件 10–20 分钟可以做完的小事。'), body, preview);
}

function nextStep(task, sent) {
  if (sent && task.state === 'draft') return '下一步 · 继续编辑并发布';
  if (sent && task.state === 'pending') return '下一步 · 查看交付并确认';
  if (sent && (task.state === 'reopen' || task.expired && task.state === 'open')) return '下一步 · 检查截止并重开';
  if (!sent && task.helping && ['claimed', 'revision'].includes(task.state)) return task.expired ? '已超时 · 请联系管理员' : '下一步 · 提交交付';
  return null;
}

export async function mine(screen) {
  const work = await screen.api('/mine');
  const sent = screen.side !== 'helped';
  const collection = sent ? work.authored : work.helped;
  const priority = collection.filter(task => nextStep(task, sent));
  const complete = collection.filter(task => ['completed', 'closed', 'cancelled', 'removed'].includes(task.state));
  const active = collection.filter(task => !priority.includes(task) && !complete.includes(task));
  const section = (title, tasks) => tasks.length ? el('section', { className: 'stack' }, el('h2', {}, title), el('div', { className: 'grid two' },
    tasks.map(task => taskCard(screen, task, nextStep(task, sent))))) : null;
  const leave = !screen.viewer.demo && fold('圈子设置', hint('退出后会立即失去圈内访问权限。未结束事项会交由管理员处理。'),
    form([], '退出这个圈子', async () => {
      if (!window.confirm('确定退出当前圈子吗？')) return;
      await screen.api('/leave', {});
      screen.recheck('已退出圈子。');
    }, { alive: screen.alive, onError: screen.conflict }));
  return el('div', { className: 'stack' }, heading('我的事项', '看下一步该做什么，也能回查已完成的记录。'),
    el('div', { className: 'toolbar' }, el('div', { className: 'switch', 'aria-label': '事项身份' },
      button('我发布的', () => screen.go('mine'), '', { 'aria-pressed': String(sent) }),
      button('我帮过的', () => screen.go('mine', { side: 'helped' }), '', { 'aria-pressed': String(!sent) }))),
    section('需要我处理', priority), section('进行中', active), section('历史记录', complete),
    !collection.length && empty(sent ? '你还没有发布请求' : '你还没有认领过请求', sent ? '从空白或任选一个模板开始。' : '到圈里的请求列表看看有没有合适的小事。',
      actions(button(sent ? '发个请求' : '找小事', () => screen.go(sent ? 'publish' : 'browse')))), leave);
}

export function deliveryList(deliveries, circle) {
  return deliveries.map((item, index) => block(`交付 ${index + 1} · ${date(item.created_at, circle)}`,
    el('div', { className: 'stack' }, copy(item.body), safeLink(item.link, '查看交付链接（新标签页）'))));
}

export async function detail(screen) {
  const taskPath = `/tasks/${screen.id}`;
  const result = await screen.api(taskPath);
  const { task, thanks, my_report: report, pilot } = result;
  const status = el('div');
  const back = actions(button('返回列表', screen.back, 'quiet'));
  const ended = screen.circle.ended_at != null;
  const command = (action, data, message) => async () => {
    await screen.api(`${taskPath}/${action}`, data);
    screen.refresh(message);
  };
  const conflict = error => {
    if (screen.conflict(error)) return true;
    if (error.status === 409 && ['already_claimed', 'expired', 'wrong_state', 'author_left'].includes(error.code)) {
      screen.refresh(error.message);
      return true;
    }
    return false;
  };
  const fast = (label, action, message, style = 'primary', confirmation) => button(label, event => {
    if (confirmation && !window.confirm(confirmation)) return;
    perform(event.currentTarget, status, command(action, {}, message), screen.alive, conflict);
  }, style);
  const opts = { alive: screen.alive, onError: conflict };
  const write = (fields, label, action, message) => form(fields, label, data => command(action, data, message)(), opts);
  const summary = panel(null, el('div', { className: 'row' }, stateBadge(task), task.category && badge(categories[task.category], 'neutral'), task.demo && badge('演示', 'warn')),
    el('h1', {}, task.title || '未命名草稿'), el('div', { className: 'meta' }, task.author && `${task.author} 发起`,
      task.helper && `· ${task.helper} 认领`, task.minutes && `· ${task.minutes} 分钟`, task.deadline && `· 截止 ${date(task.deadline, screen.circle)} (${screen.zone})`),
    task.outcome && block('希望得到什么', copy(task.outcome)), task.criteria && block('怎么验收', copy(task.criteria)));

  if (task.state === 'removed') return el('div', { className: 'stack' }, back, summary);
  const phase = [];
  if (!ended && task.claimable) phase.push(panel('可以认领', hint('认领后可查看资料。交付期限最多 24 小时，同时遵守请求截止时间。'),
    actions(fast('认领这件小事', 'claim', '认领成功。请在交付期限内提交结果。')), status));
  if (!ended && !task.own && task.state === 'open' && !task.expired && !task.claimable) phase.push(notice('发起者已退出圈子，等待管理员处理。', 'warn'));
  if (!ended && task.own && !task.expired && ['draft', 'open'].includes(task.state)) phase.push(panel(task.state === 'draft' ? '只有你能看到草稿' : '请求已开放',
    actions(button(task.state === 'draft' ? '继续编辑并发布' : '编辑请求', () => screen.go('edit', { id: task.id, from: screen.from }), 'primary'),
      task.state === 'open' && fast('取消请求', 'cancel', '请求已取消。', 'danger', '取消这件开放请求吗？')), status));
  if (['claimed', 'revision'].includes(task.state) && task.due != null) {
    const isRevision = task.state === 'revision';
    const submit = write([field('交付说明', area('body', { required: true, maxLength: 2000 })),
      field('交付链接（选填）', input('link', { type: 'url', maxLength: 1000 }))], isRevision ? '提交补充' : '提交交付', 'submit', '已提交，等待发起者确认。');
    phase.push(panel(isRevision ? '按原条件补充一次' : '交付安排', hint(`${isRevision ? '补充' : '交付'}期限 ${date(task.due, screen.circle)} · ${screen.zone}`),
      task.revision_reason && block('补充理由', copy(task.revision_reason)),
      task.expired && notice('交付已超时，请联系圈子管理员处理。', 'warn'), !ended && task.helping && !task.expired && submit,
      !ended && task.helping && actions(fast('退出认领', 'abandon', '已退出认领，等待发起者重开。', 'quiet', '退出认领后会失去私密资料访问。确定退出？')), status));
  }
  if (task.state === 'pending' && (task.own || task.helping)) {
    const stale = task.pending_since <= epoch() - 48 * 3600;
    phase.push(panel('待发起者确认', stale ? notice('等待已超过 48 小时，管理员可在处理队列跟进。', 'warn') : hint('发起者根据原验收方式检查交付。'),
      !ended && task.own && actions(fast('确认完成', 'confirm', '已确认完成。双方可看到同一条完成记录。')), status,
      !ended && task.own && !task.revision_used && fold('需要补充一次', write([field('说明与原验收条件哪里不符', area('reason', { required: true, maxLength: 480 }))],
        '发出补充请求', 'revise', '已发出补充请求，帮手有 24 小时提交。'))));
  }
  if (task.state === 'reopen' || task.state === 'open' && task.expired) {
    const reopen = form([field(`新的截止时间 · ${screen.zone}`, input('deadline', { type: 'datetime-local', required: true }))], '按新期限重新开放',
      data => command('reopen', data, '已重新开放。')(), opts);
    const keep = button('保留原截止并开放', event => perform(event.currentTarget, status,
      command('reopen', { keep_deadline: true }, '已重新开放。'), screen.alive, conflict));
    phase.push(panel('等待发起者重新开放', hint('重新开放后，其他成员可以认领。'), !ended && task.own && reopen,
      !ended && task.own && actions(task.deadline > epoch() && keep,
        task.state === 'open' && fast('取消请求', 'cancel', '请求已取消。', 'danger', '取消这件已过期的请求吗？')), status));
  }
  const privateData = (task.private_link || task.deliveries?.length) && el('section', { className: 'panel stack private' },
    el('h2', {}, '私密资料与交付'), safeLink(task.private_link, '打开私密资料（新标签页）'), deliveryList(task.deliveries || [], screen.circle));
  const completion = task.completion && el('section', { className: 'panel stack completion' }, el('h2', {}, '已确认完成'),
    copy(`完成记录 #${task.completion.id}`), hint(`${date(task.completion.occurred_at, screen.circle)} · ${screen.zone}`));
  const thanksCard = task.completion && (thanks && !thanks.withdrawn_at ? panel('私密感谢', copy(thanks.body),
    task.own && form([], '撤回感谢', command('withdraw_thanks', {}, '感谢已撤回。'), opts)) : thanks?.withdrawn_at ? panel('感谢已撤回')
    : task.own && !ended && fold('发一张谢谢卡（选填）', hint('只有你和帮手能读到。'), write([
      field('想说的话', area('body', { maxLength: 240, placeholder: '谢谢你搭把手。' })),
    ], '发送感谢', 'thank', '谢谢卡已发送。')));
  const reporting = report ? fold(report.resolved_at ? '我的举报 · 已处理' : '我的举报 · 等待处理', hint(reportKinds[report.kind]), copy(report.note))
    : !ended && task.state !== 'draft' && fold('举报或反馈问题', hint('你提交的说明只对你和圈子管理员可见。'), write([
      field('问题类型', select('kind', reportKinds, 'privacy')), field('说明', area('note', { required: true, maxLength: 600 })),
    ], '提交给管理员', 'report', '举报已提交到处理队列。'));
  const host = pilot && !ended && pilotForm(screen, taskPath, pilot, opts);
  const privateFirst = task.own && task.state === 'pending' || task.helping && ['claimed', 'revision'].includes(task.state);
  return el('div', { className: 'stack' }, back, summary, completion, privateFirst && privateData, ...phase,
    !privateFirst && privateData, thanksCard, reporting, host);
}

function pilotForm(screen, path, pilot, opts) {
  const sources = { self: '成员自发', host: '主持人促成', demo: '演示' };
  return fold('记录试点来源（管理员）', form([
    field('发布来源', select('publish_source', sources, pilot.publish_source, { disabled: pilot.publish_source === 'demo' })),
    field('认领来源', select('claim_source', { '': '无当前认领', ...sources }, pilot.claim_source, { disabled: !pilot.claim_source || pilot.claim_source === 'demo' })),
    field('主持人累计分钟', input('host_minutes', { type: 'number', min: 0, max: 1440, value: pilot.host_minutes, required: true })),
    check('发生在组织活动内', 'in_event', Boolean(pilot.in_event)),
  ], '保存试点记录', async data => {
    await screen.api(path + '/pilot_record', { ...data, host_minutes: Number(data.host_minutes), in_event: data.in_event === '1',
      ...(data.claim_source === '' && { claim_source: null }) });
    screen.refresh('试点记录已更新。');
  }, opts));
}
