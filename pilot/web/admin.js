import { actions, area, badge, button, copy, date, el, empty, epoch, field, fold, form, heading, hint, input,
  notice, panel, reportKinds, states } from './ui.js';
import { deliveryList } from './requests.js';

const reasons = { open_expired: '开放期限已过', delivery_expired: '交付已超时', confirmation_expired: '待确认超过 48 小时',
  author_left: '发起者已退出圈子', helper_left_circle: '帮手已退出圈子' };
const events = { joined: '加入圈子', left: '退出圈子', invite_issued: '创建邀请', invite_revoked: '撤销邀请', admin_granted: '设为管理员',
  published: '发布请求', edited: '编辑请求', claimed: '认领', delivered: '提交交付', completed: '确认完成',
  revision_requested: '请求补充', helper_left: '退出认领', reopened: '重新开放', cancelled: '取消', reported: '提交举报',
  admin_released: '释放占位', admin_closed_unconfirmed: '关闭未确认事项', admin_removed: '下架', report_resolved: '处理举报',
  thanked: '发送感谢', thanks_withdrawn: '撤回感谢', pilot_recorded: '记录试点来源', trial_ended: '结束试点', private_content_purged: '清理私密内容' };

function recordForm(screen, label, path, message) {
  return form([field('处理原因', area('reason', { required: true, maxLength: 600 }), '圈子管理员按需处理。公开审计只记动作和原因代码。')], label,
    async values => { await screen.api(path, values); screen.refresh(message); }, { alive: screen.alive, onError: screen.conflict });
}

function caseBlock(screen, item, queue) {
  const id = item.task_id ?? item.id;
  const end = screen.circle.ended_at != null;
  const option = (title, action, message) => fold(title, recordForm(screen, title, `/tasks/${id}/admin_${action}`, message));
  const flagged = queue.cases.find(entry => entry.id === id)?.reasons ?? [];
  const active = ['open', 'claimed', 'pending', 'revision', 'reopen'].includes(item.state);
  const selected = screen.caseId === id;
  const context = selected && (screen.caseContext?.deliveries.length ? deliveryList(screen.caseContext.deliveries, screen.circle) : hint('暂无交付内容。'));
  const process = !end && [
    flagged.some(reason => ['delivery_expired', 'helper_left_circle'].includes(reason)) && option('释放占位，等待发起者重开', 'release', '已释放占位。'),
    active && option('关闭并标为未确认', 'close', '已关闭，未记为完成。'),
    item.state !== 'removed' && option('下架请求', 'remove', '请求已下架。'),
    item.kind && fold('标记举报已处理', recordForm(screen, '保存处理结果', `/reports/${item.id}/resolve`, '举报已标记为已处理。')),
  ];
  return panel(null, el('div', { className: 'row' }, badge(states[item.state], 'neutral'),
    item.kind ? badge(reportKinds[item.kind], 'warn') : item.reasons.map(reason => badge(reasons[reason], 'warn'))),
    el('h3', { className: 'text' }, item.title),
    item.note && copy(item.note), item.created_at && hint(`举报于 ${date(item.created_at, screen.circle)}`),
    actions(button('查看请求', () => screen.open(id)), button(selected ? '收起私密上下文' : '查看必要交付',
      () => screen.go('admin', selected ? {} : { caseId: id }))),
    selected && el('div', { className: 'stack divider' }, context || hint('无法读取私密交付。')),
    ...(process || []));
}

function aggregate(summary) {
  const metric = (label, value) => el('div', { className: 'metric' }, el('strong', {}, String(value)), hint(label));
  const firstClaim = value => value == null ? '—' : value < 60 ? `${value} 秒` : `${Math.round(value / 60)} 分钟`;
  const group = (label, data) => panel(label, el('div', { className: 'grid two' }, metric('请求', data.requests), metric('已确认完成', data.completed),
    metric('换角色后完成', data.role_changes), metric('首次认领中位用时', firstClaim(data.first_claim_seconds))));
  const download = button('下载汇总 JSON', () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(summary, null, 2)], { type: 'application/json' }));
    el('a', { href: url, download: 'curious-commons-pilot-summary.json' }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  return fold('查看试点汇总', el('div', { className: 'grid two' }, group('自然发生', summary.natural), group('主持人促成', summary.host)),
    hint(`主持人累计 ${summary.host_minutes} 分钟 · 活动内 ${summary.activity.organized} 件 · 活动外 ${summary.activity.outside} 件 · 排除演示 ${summary.demo_excluded} 件`), actions(download));
}

function invitations(screen, rows) {
  const created = el('div', { className: 'stack' });
  const ended = screen.circle.ended_at != null;
  const issue = form([el('div', { className: 'grid two' },
    field('有效天数', input('days', { type: 'number', value: 7, min: 1, max: 14, required: true })),
    field('可使用次数', input('uses', { type: 'number', value: 1, min: 1, max: 8, required: true })))], '生成邀请链接', async data => {
    const { token } = await screen.api('/invites', { days: Number(data.days), uses: Number(data.uses) });
    const link = `${location.origin}/#invite=${encodeURIComponent(token)}`;
    const readonly = input('invitation-url', { value: link, readOnly: true });
    readonly.addEventListener('focus', () => readonly.select());
    const message = el('div', { role: 'status' });
    created.replaceChildren(notice('邀请已生成。请复制并通过你的私密渠道交给受邀成员。'), field('邀请链接', readonly),
      actions(button('复制邀请链接', async () => {
        try {
          await navigator.clipboard.writeText(link);
          message.textContent = '已复制。';
        } catch {
          readonly.focus();
          message.textContent = '请复制已选中的链接。';
        }
      }), button('返回邀请列表', () => screen.refresh())), message);
    readonly.focus();
  }, { alive: screen.alive, onError: screen.conflict });
  const list = rows.map(invite => {
    const active = !invite.revoked && invite.remaining > 0 && invite.expires > epoch();
    const state = invite.revoked ? '已撤销' : !invite.remaining ? '已用完' : active ? '有效' : '已过期';
    const revoke = form([], '撤销邀请', async () => {
      await screen.api(`/invites/${invite.id}/revoke`, {});
      screen.refresh('邀请已撤销。');
    }, { alive: screen.alive, onError: screen.conflict });
    return el('div', { className: 'row divider' }, badge(state, active ? '' : 'neutral'),
      hint(`#${invite.id} · 余 ${invite.remaining} 次 · 截止 ${date(invite.expires, screen.circle)}`), active && revoke);
  });
  return fold('成员邀请', hint('邀请限时限次。已加入的成员使用自己的账号登录。'),
    !ended && issue, created, list.length ? list : hint('暂时没有已生成的邀请。'));
}

function membersBlock(screen, members) {
  return fold('圈内成员', members.map(member => {
    const promote = form([], '设为管理员', async () => {
      if (!window.confirm(`让 ${member.name} 管理本圈邀请和处理队列？`)) return;
      await screen.api(`/members/${member.user_id}/promote`, {});
      screen.refresh('已更新成员角色。');
    }, { alive: screen.alive, onError: screen.conflict });
    return el('div', { className: 'row divider' }, copy(member.name), badge(member.role === 'admin' ? '管理员' : '成员', 'neutral'),
      member.role === 'member' && !screen.viewer.demo && screen.circle.ended_at == null && promote);
  }));
}

export async function admin(screen) {
  const [queue, { invitations: invites }, { members }, { events: audit }, summary] = await Promise.all(
    ['/queue', '/invites', '/members', '/audit', '/summary'].map(path => screen.api(path)));
  // Queue context is fetched on demand and only while the server still flags the case.
  if (screen.caseId) {
    try { screen.caseContext = await screen.api(`/queue/${screen.caseId}`); }
    catch (error) { if (error.code !== 'not_in_queue') throw error; }
  }
  const logs = fold('操作审计', hint('记录动作、时间和状态，不展示私密原文。'),
    audit.length ? el('ul', { className: 'list' }, audit.map(item => el('li', { className: 'text' },
      `${date(item.occurred_at, screen.circle)} · ${events[item.kind] || item.kind}${item.actor ? ` · ${item.actor}` : ''}`,
      item.task_id ? ` · 请求 #${item.task_id}` : '', item.after_state ? ` · ${states[item.before_state] || '—'} → ${states[item.after_state]}` : '',
      item.reason_code ? ` · ${item.reason_code}` : ''))) : hint('暂时没有操作记录。'));
  const end = !screen.viewer.demo && screen.circle.ended_at == null && fold('结束试点',
    hint('结束后停止新任务。运行中的服务从第 29 天开始清理私密原文。请按参与者告知核对保留范围。'),
    form([], '结束这个圈子的试点', async () => {
      if (!window.confirm(`结束「${screen.circle.name}」试点并启动内容清理期限？`)) return;
      await screen.api('/end', { confirmed: true });
      screen.recheck('试点已结束。');
    }, { alive: screen.alive, onError: screen.conflict }));
  return el('div', { className: 'stack' }, heading('处理队列', '跟进超时、成员退出和私密举报。只有发起者可以确认完成。'),
    queue.cases.length ? el('section', { className: 'stack' }, el('h2', {}, '需要跟进的请求'), queue.cases.map(item => caseBlock(screen, item, queue)))
      : empty('当前没有超时或退出事项', '需要跟进的请求会显示在这里。'),
    queue.reports.length ? el('section', { className: 'stack' }, el('h2', {}, '未处理举报'), queue.reports.map(item => caseBlock(screen, item, queue)))
      : empty('当前没有未处理举报', '提交给管理员的私密举报会显示在这里。'),
    !screen.viewer.demo && invitations(screen, invites), membersBlock(screen, members), aggregate(summary), logs, end);
}
