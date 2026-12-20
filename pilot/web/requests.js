import { actions, area, badge, block, button, categories, check, commonsArt, copy, date, el, empty, epoch, field, fold, form, heading,
  hint, icon, input, local, nonce, notice, panel, perform, remaining, reportKinds, safeLink, select, stateBadge } from './ui.js';

const templates = {
  playtest: { description: '走一遍流程，找一个卡点', title: '用手机试一下一个关键路径', outcome: '用一台手机走完一个指定路径，写下在哪里卡住。',
    criteria: '给出一个卡点和一条优先修改建议。', minutes: 15 },
  proofread: { description: '读一小段话，给两处建议', title: '帮我校对一段短文', outcome: '阅读一段不超过 200 字、可分享的文案。',
    criteria: '指出两处可以改进的地方，每处给一个修改建议。', minutes: 10 },
  pitch: { description: '听三分钟，指出一处疑问', title: '听我讲一段三分钟路演', outcome: '看一段可分享的三分钟录屏，判断能否理解用途。',
    criteria: '写下你理解的用途，以及一个没听明白的点。', minutes: 20 },
};

function categoryIcon(category) {
  return el('span', { className: `category-icon category-${category}` }, icon(category));
}

function taskCard(screen, task, next) {
  const title = task.title || '未命名草稿';
  const claimable = screen.name === 'browse' && task.claimable && screen.circle.ended_at == null;
  const action = claimable ? '我能帮' : '查看详情';
  const category = task.category || 'other';
  const deadline = `${date(task.deadline, screen.circle)} · ${screen.zone}`;
  const meta = el('div', { className: 'meta' }, task.minutes && el('span', {}, icon('clock'), `${task.minutes} 分钟`),
    task.deadline && el('span', { title: deadline }, icon('calendar'), task.state === 'open' ? remaining(task.deadline) : deadline));
  return el('article', { className: 'panel card task-card' },
    el('div', { className: 'task-top' }, categoryIcon(category),
      el('div', { className: 'row' }, task.category && badge(categories[category], 'neutral'),
        task.demo && badge('演示', 'warn'), task.reward && badge(`悬赏 ${task.reward} 分`), stateBadge(task))),
    el('h3', { className: 'text' }, title), task.outcome && copy(task.outcome), next && hint(next),
    el('div', { className: 'task-footer' }, meta,
      button([action, icon('arrow')], () => screen.open(task.id), claimable ? 'soft' : 'quiet', { 'aria-label': `${action}：${title}` })));
}

function templateCard(name, activate, props) {
  const template = templates[name];
  return button([categoryIcon(name), el('span', { className: 'template-copy' }, el('strong', {}, categories[name]),
    el('small', {}, template.description)), el('span', { className: 'template-time' }, `${template.minutes} 分钟`), icon('chevron')],
  activate, 'template-choice', { 'aria-label': categories[name], 'aria-description': `${template.description} · ${template.minutes} 分钟`, ...props });
}

function templateShelf(screen) {
  return el('aside', { className: 'panel template-shelf', 'aria-labelledby': 'request-templates' },
    el('h2', { id: 'request-templates' }, '从模板开始'), hint('选一个模板，写清想请人帮什么。'),
    el('div', { className: 'template-list' }, Object.keys(templates).map(name =>
      templateCard(name, () => screen.go('publish', { template: name })))));
}

export async function browse(screen) {
  const tab = screen.mode === 'offers' ? 'offers' : 'tasks';
  // Filters replace this view instance so fast repeated changes cannot publish stale results.
  const switches = el('div', { className: 'switch', 'aria-label': '浏览内容' },
    button('需要帮忙', () => screen.go('browse', { mode: 'tasks' }, '', 'tasks-filter'), '',
      { id: 'tasks-filter', 'aria-pressed': String(tab === 'tasks') }),
    button('我能帮什么', () => screen.go('browse', { mode: 'offers' }, '', 'offers-filter'), '',
      { id: 'offers-filter', 'aria-pressed': String(tab === 'offers') }));
  const ended = screen.circle.ended_at != null;
  const header = el('section', { className: 'hero' }, el('div', { className: 'hero-copy' },
    el('h1', {}, '小事，互相', el('br'), '搭把手。'),
    el('p', {}, '留出十几分钟，帮圈友试玩网页、校对短文，或听一段路演。'),
    !ended && button([icon('plus'), '发个请求'], () => screen.go('publish'), 'primary')), commonsArt());
  let control, body, count;
  if (tab === 'tasks') {
    control = check('只看可认领', 'available', Boolean(screen.only));
    control.querySelector('input').id = 'available-filter';
    control.addEventListener('change', event => screen.go('browse', { only: event.target.checked }, '', 'available-filter'));
    const { tasks } = await screen.api(`/tasks${screen.only ? '?available=1' : ''}`);
    if (tasks.length) count = `${tasks.length} 件请求 · 按截止时间排序`;
    body = tasks.length ? el('div', { className: 'card-list' }, tasks.map(task => taskCard(screen, task)))
      : empty(screen.only ? '暂时没有你能认领的请求' : '圈里还没有开放请求',
        screen.only ? '可以回到全部请求查看其他事项。' : `示例 · ${templates.playtest.title}。${templates.playtest.criteria}`,
        actions(screen.only ? button('查看全部请求', () => screen.go('browse')) : !ended && button('用这个示例写请求', () => screen.go('publish', { template: 'playtest' }))));
  } else {
    const category = screen.category || '';
    const picker = select('category', { '': '全部分类', ...categories }, category);
    picker.id = 'category-filter';
    picker.setAttribute('aria-label', '帮忙分类');
    control = picker;
    picker.addEventListener('change', () => screen.go('browse', { mode: 'offers', category: picker.value }, '', 'category-filter'));
    const { offers, own } = await screen.api(`/offers${category ? `?category=${encodeURIComponent(category)}` : ''}`);
    const cards = offers.map(offer => el('article', { className: 'panel card' },
      el('div', { className: 'task-top' }, categoryIcon(offer.category), badge(categories[offer.category], 'neutral')),
      el('h3', { className: 'text' }, offer.direction), copy(offer.boundary),
      hint(`${offer.name} · 有效期至 ${date(offer.expires, screen.circle)} · ${screen.zone}`),
      !ended && actions(button(['带着这项能力写个请求', icon('arrow')], () => screen.go('publish', { category: offer.category }), 'soft'))));
    body = el('div', { className: 'stack' },
      !ended && offerEditor(screen, own),
      cards.length ? el('div', { className: 'card-list' }, cards)
        : empty('这个分类目前没有供给卡', ended ? '试点已结束。' : '你可以直接发求助，也可以留一张自己能帮忙的卡。'));
  }
  return el('div', { className: 'browse-page' }, header,
    el('div', { className: 'browse-layout' }, el('section', { className: 'browse-results', 'aria-label': '圈内互助列表' },
      el('div', { className: 'toolbar browse-toolbar' }, switches, control), count && hint(count), body), !ended && templateShelf(screen)));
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
  if (task && (!task.own || task.editable === false || !['draft', 'open'].includes(task.state))) {
    return empty('目前无法编辑这件小事', '请打开详情确认当前状态。', actions(button('回到任务详情', () => screen.go('task', { id: task.id, from: screen.from }))));
  }
  const editorTitle = task?.state === 'open' ? '修订请求' : '发个请求';
  const body = el('div', { className: 'stack' });
  const preview = el('section', { className: 'panel stack', hidden: true });
  const pageTitle = heading(editorTitle, screen.category ? `已选「${categories[screen.category]}」分类。请求向同圈成员开放。` : '给圈友一件 10–20 分钟可以做完的小事。');
  const key = nonce();
  const status = el('div');
  const preset = !task && templates[screen.template];
  const fields = task || preset;
  const title = input('title', { value: fields?.title || '', required: true, maxLength: 120 });
  const outcome = area('outcome', { value: fields?.outcome || '', required: true, maxLength: 480 });
  const criteria = area('criteria', { value: fields?.criteria || '', required: true, maxLength: 480 });
  const minutes = select('minutes', { '': '选择预计耗时', 10: '10 分钟', 15: '15 分钟', 20: '20 分钟' }, fields?.minutes || '', { required: true });
  const category = select('category', categories, task?.category || (preset && screen.template) || screen.category || 'other');
  const deadline = input('deadline', { type: 'datetime-local', value: local(task?.deadline, screen.circle), required: true });
  const privateLink = input('private_link', { type: 'url', value: task?.private_link || '', maxLength: 1000 });
  const reward = screen.rewardTasks && task?.state !== 'open'
    ? input('reward', { type: 'number', min: 0, max: 30, step: 1, inputMode: 'numeric', value: task?.reward || '' }) : null;
  const getData = () => ({ title: title.value.trim(), outcome: outcome.value.trim(), criteria: criteria.value.trim(),
    minutes: minutes.value ? Number(minutes.value) : null, category: category.value, deadline: deadline.value,
    private_link: privateLink.value.trim(), source: task?.publish_source || 'self', in_event: Boolean(task?.in_event), request_key: key,
    ...(reward && { reward: Number(reward.value) }) });
  const initial = JSON.stringify(getData());
  let sending = false;
  let retry = false;
  screen.protect(() => !sending && (initial === JSON.stringify(getData()) && !retry ||
    window.confirm(retry ? '还没确认服务器是否已保存。确定离开这一页？' : '这页的改动还没保存。确定离开？')));
  const save = async (data, intent) => {
    const result = await screen.api(task ? `/tasks/${task.id}/edit` : '/tasks', { ...data, intent, ...(task && { version: task.version }) });
    const published = result.task.state === 'open';
    const message = result.task.reward && published ? `请求已发布，${result.task.reward} 分已托管。`
      : published ? '请求已发布到圈内。' : '草稿已保存，只有你能看到。';
    screen.go('task', { id: result.task.id, from: { name: 'mine' } }, message);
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
    [title, outcome, criteria].forEach(control => control.setCustomValidity(''));
    minutes.value = template?.minutes || '';
    category.value = name || screen.category || 'other';
    presetControls.forEach(control => control.setAttribute('aria-pressed', String(control.dataset.template === name)));
    title.focus();
  }

  // If the server may have accepted this request, a retry sends the original snapshot.
  let attempt;
  const commit = (control, result, data, intent) => {
    if (sending) return;
    attempt ??= { data, intent };
    const others = [...body.querySelectorAll('button, input, select, textarea'), ...preview.querySelectorAll('button')]
      .filter(item => item !== control);
    const lock = locked => others.forEach(item => { item.disabled = locked; });
    lock(true);
    sending = true;
    const onError = error => {
      retry = !error.status || error.status >= 500;
      if (retry) {
        result.replaceChildren(notice('还没收到保存结果。请重试，同一份内容只会保存一次。', 'error'));
        return true;
      }
      return editorError(error);
    };
    perform(control, result, () => save(attempt.data, attempt.intent), screen.alive, onError).finally(() => {
      sending = false;
      if (!retry) { attempt = undefined; lock(false); }
    });
  };
  const saveDraft = button('保存草稿', event => {
    if (!linkOK() || (reward && !reward.reportValidity()) || deadline.validity.badInput && !deadline.reportValidity()) return;
    commit(event.currentTarget, status, getData(), 'draft');
  });
  const editorForm = el('form', { className: 'stack' }, field('标题', title, '一句话写清要帮什么。'),
    field('希望得到什么', outcome), field('怎么验收', criteria),
    el('div', { className: 'grid two' }, field('预计耗时', minutes), field(`希望完成前 · ${screen.zone}`, deadline)),
    reward && field('悬赏积分（选填）', reward, '发布时托管演示积分。悬赏截止须在发布后 24 小时内，留空按普通请求发布。'),
    field('任务分类', category), field('私密资料链接（选填）', privateLink, '只有你和当前认领者能看到。请使用可合法分享的资料。'),
    hint('请勿提交个人隐私、真实凭据或需要转账的请求。'),
    el('div', { className: 'editor-actions' }, status,
      actions(task?.state !== 'open' && saveDraft, button('预览请求', null, 'primary', { type: 'submit' }))));
  editorForm.addEventListener('input', event => {
    event.target.setCustomValidity?.('');
    if (event.target === reward) deadline.setCustomValidity('');
  });
  function linkOK() {
    if (privateLink.value) {
      let url;
      try { url = new URL(privateLink.value); } catch { /* Show the field feedback below. */ }
      if (!url || !['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password) {
        privateLink.setCustomValidity('请输入不含登录凭据的 HTTP 或 HTTPS 链接。');
      }
    }
    return privateLink.reportValidity();
  }
  editorForm.addEventListener('submit', event => {
    event.preventDefault();
    if (sending || retry || !linkOK()) return;
    for (const control of [title, outcome, criteria]) {
      if (control.value.trim()) continue;
      control.setCustomValidity('请填写内容。');
      control.reportValidity();
      return;
    }
    if (deadline.value <= local(epoch(), screen.circle)) {
      deadline.setCustomValidity('请选择未来的截止时间。');
      deadline.reportValidity();
      return;
    }
    const data = getData();
    if (data.reward && deadline.value > local(epoch() + 86400, screen.circle)) {
      deadline.setCustomValidity('悬赏截止须在发布后 24 小时内。');
      deadline.reportValidity();
      return;
    }
    const result = el('div', { 'data-preview-status': '' });
    const back = button('返回修改', () => {
      preview.hidden = true;
      body.hidden = false;
      pageTitle.hidden = false;
      title.focus();
    });
    const submit = button(task?.state === 'open' ? '确认保存修订' : '确认发布', click => {
      commit(click.currentTarget, result, data, 'publish');
    }, 'primary');
    preview.replaceChildren(el('h1', { tabIndex: -1 }, '发布前预览'), el('div', { className: 'row' }, badge(categories[data.category]), badge(`${data.minutes} 分钟`, 'neutral'),
      data.reward && badge(`托管 ${data.reward} 分`)),
      el('h2', { className: 'text' }, data.title), block('希望得到什么', copy(data.outcome)), block('怎么验收', copy(data.criteria)),
      hint(`截止于 ${data.deadline.replace('T', ' ')} · ${screen.zone}`),
      data.private_link && notice(`私密资料 · ${new URL(data.private_link).host}。认领后可见。`),
      el('div', { className: 'editor-actions' }, result, actions(back, submit)));
    pageTitle.hidden = true;
    body.hidden = true;
    preview.hidden = false;
    preview.querySelector('h1').focus();
  });
  const presetControls = Object.keys(templates).map(name => {
    const control = templateCard(name, () => applyTemplate(name), { 'aria-pressed': String(name === screen.template) });
    control.dataset.template = name;
    return control;
  });
  const blank = button([categoryIcon('plus'), el('span', { className: 'template-copy' }, '空白请求')],
    () => applyTemplate(''), 'template-choice', { 'aria-pressed': String(!preset) });
  blank.dataset.template = '';
  presetControls.push(blank);
  body.append(!task && panel('选择模板', el('div', { className: 'editor-templates' }, presetControls)),
    panel(task ? '编辑内容' : '写清这件小事', editorForm));
  return el('div', { className: 'stack editor-page' }, pageTitle, body, preview);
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
  const reporting = screen.side === 'reports';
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
  const views = { authored: '我发布的', helped: '我帮过的', reports: '我的举报' };
  const header = heading('我的事项', '查看待办、完成记录和举报进度。');
  const switches = el('div', { className: 'switch', role: 'group', 'aria-label': '我的事项分类' },
    Object.entries(views).map(([side, label]) => button(label, () => screen.go('mine', { side }, '', `mine-${side}`), '',
      { id: `mine-${side}`, 'aria-pressed': String(side === (screen.side || 'authored')) })));
  const toolbar = el('div', { className: 'toolbar' }, switches);
  if (reporting) {
    const list = work.reports.map(report => panel(null,
      el('div', { className: 'row' }, badge(report.resolved_at == null ? '等待处理' : '已处理', report.resolved_at == null ? 'warn' : ''),
        badge(reportKinds[report.kind], 'neutral')),
      el('h2', { className: 'text' }, report.title), hint(`提交于 ${date(report.created_at, screen.circle)} · ${screen.zone}`),
      actions(button('查看举报', () => screen.open(report.task_id), 'soft', { 'aria-label': `查看举报：${report.title}` }))));
    return el('div', { className: 'stack' }, header, toolbar, list.length ? list : empty('你还没有提交举报', '提交后可以在这里查看处理状态。'));
  }
  return el('div', { className: 'stack' }, header, toolbar,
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
  const back = actions(button([icon('back'), '返回列表'], screen.back, 'quiet'));
  const ended = screen.circle.ended_at != null;
  let sending = false;
  const command = (action, data, message) => async () => {
    sending = true;
    try {
      await screen.api(`${taskPath}/${action}`, { ...data, version: task.version });
      const target = { claim: 'delivery-heading', submit: 'review-heading', confirm: 'completion-heading', settle_reward: 'completion-heading' }[action];
      screen.refresh(message, target);
    } finally {
      sending = false;
    }
  };
  const conflict = error => {
    if (screen.conflict(error)) return true;
    if (error.status === 409 && ['already_claimed', 'expired', 'wrong_state', 'author_left', 'version_changed'].includes(error.code)) {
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
  const cancelReward = task.reward && task.own && !ended && fast('取消并退回积分', 'cancel', '悬赏已退回发起者的钱包。', 'danger', '确认取消任务并退回悬赏积分？');
  const reviewing = task.state === 'pending' && (task.own || task.helping);
  const delivering = !ended && task.helping && !task.expired && ['claimed', 'revision'].includes(task.state);
  const jumpTarget = reviewing && task.own ? 'review-heading' : delivering ? 'delivery-heading' : null;
  const jump = jumpTarget && button(reviewing ? '查看交付并确认' : '去填写交付', () => document.getElementById(jumpTarget)?.focus(), 'quiet');
  const summary = panel(null, el('div', { className: 'row' }, stateBadge(task), task.category && badge(categories[task.category], 'neutral'),
    task.demo && badge('演示', 'warn'), task.reward && badge(`悬赏 ${task.reward} 分`)),
    el('h1', {}, task.title || '未命名草稿'), el('div', { className: 'meta' }, task.author && `${task.author} 发起`,
      task.helper && `· ${task.helper} 认领`, task.minutes && `· ${task.minutes} 分钟`, task.deadline && `· 截止 ${date(task.deadline, screen.circle)} (${screen.zone})`),
    jump && actions(jump),
    task.outcome && block('希望得到什么', copy(task.outcome)), task.criteria && block('怎么验收', copy(task.criteria)));

  const reporting = report ? panel(report.resolved_at != null ? '我的举报 · 已处理' : '我的举报 · 等待处理',
    hint(reportKinds[report.kind]), report.note && copy(report.note),
    report.resolved_at != null && hint(`处理于 ${date(report.resolved_at, screen.circle)} · ${screen.zone}`))
    : !ended && !['draft', 'removed'].includes(task.state) && fold('举报或反馈问题', hint('你提交的说明只对你和圈子管理员可见。'), write([
      field('问题类型', select('kind', reportKinds, 'privacy')), field('说明', area('note', { required: true, maxLength: 600 })),
    ], '提交给管理员', 'report', '举报已提交到处理队列。'));
  if (task.state === 'removed') return el('div', { className: 'stack' }, back, summary, reporting);
  const phase = [];
  if (!ended && task.claimable) phase.push(panel('可以认领', hint('认领后可查看私密资料。交付期限从认领时起最多 24 小时。'),
    hint(`现在认领，最晚约在 ${date(Math.min(task.deadline, epoch() + 86400), screen.circle)} · ${screen.zone} 交付。`),
    actions(fast('认领这件小事', 'claim', '认领成功。请在交付期限内提交结果。')), status));
  if (!ended && !task.own && task.state === 'open' && !task.expired && !task.claimable) phase.push(notice('发起者已退出圈子，等待管理员处理。', 'warn'));
  if (!ended && task.own && !task.expired && ['draft', 'open'].includes(task.state)) phase.push(panel(task.state === 'draft' ? '只有你能看到草稿' : '请求已开放',
    task.editable === false && hint(task.reward ? '悬赏已托管。取消任务后可取回积分。' : '曾有成员认领，继续沿用原验收条件。'),
    actions(task.editable !== false && button(task.state === 'draft' ? '继续编辑并发布' : '编辑请求', () => screen.go('edit', { id: task.id, from: screen.from }), 'primary'),
      task.state === 'open' && (cancelReward || fast('取消请求', 'cancel', '请求已取消。', 'danger', '取消这件开放请求吗？'))), status));
  if (['claimed', 'revision'].includes(task.state) && task.due != null) {
    const isRevision = task.state === 'revision';
    const submit = write([field('交付说明', area('body', { required: true, maxLength: 2000 })),
      field('交付链接（选填）', input('link', { type: 'url', maxLength: 1000 }))], isRevision ? '提交补充' : '提交交付', 'submit', '已提交，等待发起者确认。');
    if (delivering) screen.protect(() => !sending && (![...submit.querySelectorAll('textarea, input')].some(input => input.value.trim()) ||
      window.confirm('交付还没提交。确定离开？')));
    phase.push(panel(null, el('h2', { id: 'delivery-heading', tabIndex: -1 }, isRevision ? '按原条件补充一次' : delivering ? '填写交付' : '交付安排'),
      hint(`${isRevision ? '补充' : '交付'}期限 ${date(task.due, screen.circle)} · ${screen.zone}`),
      delivering && safeLink(task.private_link, '打开私密资料（新标签页）'),
      task.revision_reason && block('补充理由', copy(task.revision_reason)),
      task.expired && notice(task.reward ? '交付已超时，发起者可以取回悬赏。' : '交付已超时，请联系圈子管理员处理。', 'warn'), delivering && submit,
      task.expired && cancelReward && actions(cancelReward),
      !ended && task.helping && actions(fast('退出认领', 'abandon', '已退出认领，等待发起者重开。', 'quiet', '退出认领后会失去私密资料访问。确定退出？')), status));
  }
  if (reviewing) {
    const stale = task.pending_since <= epoch() - 48 * 3600;
    const deliveries = task.deliveries || [];
    const latest = deliveries.at(-1);
    const prior = deliveries.slice(0, -1);
    const rewardNote = task.own ? '确认后，托管积分会结算给帮手。'
      : `发起者确认后积分到账。若满 24 小时仍待确认，可在 ${date(task.settle_at, screen.circle)} · ${screen.zone} 后领取悬赏。`;
    phase.push(panel(null, el('h2', { id: 'review-heading', tabIndex: -1 }, task.own ? '查看最新交付' : '待发起者确认'),
      task.reward ? hint(rewardNote) : stale ? notice('等待已超过 48 小时，管理员可在处理队列跟进。', 'warn') : hint(task.own ? '按原验收方式检查。确认后，双方会收到同一条完成记录。' : '交付已送达，你可以在这里查看确认结果。'),
      latest && el('div', { className: 'review-delivery stack' }, hint(`提交于 ${date(latest.created_at, screen.circle)} · ${screen.zone}`),
        copy(latest.body), safeLink(latest.link, '查看交付链接（新标签页）')),
      !ended && task.own && actions(task.reward ? fast('确认完成并结算', 'confirm', `已结算 ${task.reward} 分。`)
        : fast('确认完成', 'confirm', '已确认完成。双方可看到同一条完成记录。')),
      !ended && task.settle_at && task.settle_at <= epoch() && actions(fast('领取逾期悬赏', 'settle_reward', '逾期悬赏已到账。')), status,
      !task.reward && !ended && task.own && !task.revision_used && fold('需要补充一次', write([field('说明与原验收条件哪里不符', area('reason', { required: true, maxLength: 480 }))],
        '发出补充请求', 'revise', '已发出补充请求，帮手有 24 小时提交。')),
      prior.length > 0 && fold('查看早前交付', deliveryList(prior, screen.circle))));
  }
  if (task.state === 'reopen' || task.state === 'open' && task.expired) {
    const canKeep = task.deadline > epoch();
    const reopen = form([field(`新的截止时间 · ${screen.zone}`, input('deadline', { type: 'datetime-local', required: true }))], '按新期限重新开放',
      data => command('reopen', data, '已重新开放。')(), opts);
    const keep = button('保留原截止并开放', event => perform(event.currentTarget, status,
      command('reopen', { keep_deadline: true }, '已重新开放。'), screen.alive, conflict));
    const next = task.reward ? (canKeep ? '沿用原截止时间可以重新开放。' : '发起者可以取消任务并取回悬赏。')
      : (canKeep ? '发起者可以沿用原截止时间，或选一个新时间再开放。' : '原截止时间已过，发起者需要选一个未来的截止时间。');
    phase.push(panel(task.reward && !canKeep ? '悬赏已到期' : '等待发起者重新开放', hint(next),
      !task.reward && !ended && task.own && reopen,
      !ended && task.own && actions(canKeep && keep,
        cancelReward || (task.state === 'open' && fast('取消请求', 'cancel', '请求已取消。', 'danger', '取消这件已过期的请求吗？'))), status));
  }
  const privateLink = delivering ? null : safeLink(task.private_link, '打开私密资料（新标签页）');
  const deliveries = reviewing ? [] : deliveryList(task.deliveries || [], screen.circle);
  const privateData = (privateLink || deliveries.length > 0) && el('section', { className: 'panel stack private' },
    el('h2', {}, '私密资料与交付'), privateLink, deliveries);
  const completion = task.completion && el('section', { className: 'panel completion' }, el('span', { className: 'completion-mark' }, icon('check')),
    el('div', { className: 'completion-copy' }, el('h2', { id: 'completion-heading' }, '一起完成了一件小事'),
      copy(`完成记录 #${task.completion.id}`), hint(`${date(task.completion.occurred_at, screen.circle)} · ${screen.zone}`),
      task.reward && copy(task.helping ? `钱包到账 +${task.reward} 分` : `已向帮手结算 ${task.reward} 分`),
      task.reward && task.helping && actions(button('查看钱包', () => screen.go('wallet'), 'quiet'))));
  const thanksCard = task.completion && (thanks && !thanks.withdrawn_at ? panel('私密感谢', copy(thanks.body),
    task.own && form([], '撤回感谢', command('withdraw_thanks', {}, '感谢已撤回。'), opts)) : thanks?.withdrawn_at ? panel('感谢已撤回')
    : task.own && !ended && fold('发一张谢谢卡（选填）', hint('只有你和帮手能读到。'), write([
      field('想说的话', area('body', { maxLength: 240, placeholder: '谢谢你搭把手。' })),
    ], '发送感谢', 'thank', '谢谢卡已发送。')));
  const host = pilot && !ended && pilotForm(screen, taskPath, pilot, opts);
  return el('div', { className: 'stack' }, back, summary, completion, ...phase, privateData, thanksCard, reporting, host);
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
