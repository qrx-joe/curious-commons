// Run with Playwright and Chrome or Chromium. The server uses a separate temporary pilot database.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { mkdir, mkdtemp, rm, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require(process.env.PILOT_PLAYWRIGHT_MODULE || 'playwright');

const root = path.resolve(__dirname, '..');
const scratch = path.join(root, '.pilot');
const hour = 3600;
const password = 'browser-fixture-passphrase';
const base = '/api/circles/1';
const taskPath = id => base + '/tasks/' + id;
const titleFrom = data => '浏览器验收 ' + data;
const head = (page, name, level) => page.getByRole('heading', { name, exact: true, level });
const button = (page, name) => page.getByRole('button', { name, exact: typeof name === 'string' });
const nav = (page, name) => page.getByRole('navigation', { name: '主要导航' }).getByRole('button', { name, exact: true });
const levelOne = (page, name) => head(page, name, 1).waitFor();
const text = (page, message) => page.locator('#content').getByText(message, { exact: typeof message === 'string' }).waitFor();
const disclosure = (page, label) => page.locator('summary').getByText(label, { exact: true }).click();
const ready = page => page.locator('#content[aria-busy=false]').waitFor();
const fits = async page => assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

const fixture = [
  'import sys',
  'from pathlib import Path',
  'from pilot.server import PilotServer',
  'from pilot.store import Store, create_circle',
  'folder = Path(sys.argv[1])',
  'store = Store(folder / "pilot.db", clock=lambda: int((folder / "clock").read_text()))',
  'with store.connection(write=True) as conn:',
  '    create_circle(conn, "alice", sys.argv[2], "前端验收主圈", 480)',
  '    create_circle(conn, "charlie", sys.argv[2], "前端验收另一圈", 0)',
  'with PilotServer(0, store) as server:',
  '    print(server.server_port, flush=True)',
  '    server.serve_forever()',
].join('\n');

async function call(page, route, data, expected = 200) {
  const request = page.context().request;
  const response = data === undefined ? await request.get(route) : await request.post(route, { data });
  const payload = await response.json();
  assert.equal(response.status(), expected, route + ' · ' + (payload.error || response.status()));
  return payload;
}

async function login(page, username) {
  await page.getByLabel('账号', { exact: true }).fill(username);
  await page.getByLabel('口令', { exact: true }).fill(password);
  await button(page, '登录').click();
}

async function admin(page, view = '待处理') {
  await nav(page, '处理队列').click();
  await head(page, '处理队列').waitFor();
  if (view !== '待处理') await button(page, view).click();
  await ready(page);
  await fits(page);
}

async function issue(page, uses = 1) {
  await page.getByLabel('可使用次数').fill(String(uses));
  await button(page, '生成邀请链接').click();
  const input = page.getByLabel('邀请链接', { exact: true });
  await input.waitFor();
  const url = await input.inputValue();
  await button(page, '返回邀请列表').click();
  await head(page, '已生成的邀请').waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'invite-list');
  return url;
}

async function open(page, title) {
  await nav(page, '找小事').click();
  const card = page.locator('.task-card').filter({ has: head(page, title, 3) });
  await card.getByRole('button').click();
  await levelOne(page, title);
}

async function mine(page, title, side = '我发布的') {
  await nav(page, '我的').click();
  await head(page, '我的事项').waitFor();
  if (side !== '我发布的') await button(page, side).click();
  await page.locator('.task-card').filter({ has: head(page, title, 3) }).getByRole('button').click();
  await levelOne(page, title);
}

async function publish(page, title, deadline, privateLink, template = true) {
  if (template) {
    await nav(page, '找小事').click();
    await page.locator('.template-shelf').getByRole('button', { name: '手机试玩', exact: true }).click();
  }
  await levelOne(page, '发个请求');
  if (template) assert.equal(await page.locator('[name=title]').inputValue(), '用手机试一下一个关键路径');
  await page.locator('[name=title]').fill(title);
  if (!template) {
    await page.locator('[name=outcome]').fill('检查一个页面步骤。');
    await page.locator('[name=criteria]').fill('给一条建议。');
    await page.locator('[name=minutes]').selectOption('15');
  }
  await page.locator('[name=deadline]').fill(deadline);
  if (privateLink) await page.locator('[name=private_link]').fill(privateLink);
  await button(page, '预览请求').click();
  await levelOne(page, '发布前预览');
  assert(!(await call(page, base + '/mine')).authored.some(task => task.title === title));
  await button(page, '确认发布').click();
  await levelOne(page, title);
  await fits(page);
  return (await call(page, base + '/mine')).authored.find(task => task.title === title).id;
}

async function deliver(page, notes, revision = false) {
  await page.getByLabel('交付说明', { exact: true }).fill(notes);
  await button(page, revision ? '提交补充' : '提交交付').click();
  await head(page, '待发起者确认').waitFor();
}

function caseFor(page, title, lane = '需要跟进的请求') {
  return page.getByRole('region', { name: lane }).locator('section.panel').filter({ has: head(page, title, 3) });
}

async function processCase(card, disclosureLabel, submitLabel, reason) {
  await card.locator('summary').getByText(disclosureLabel, { exact: true }).click();
  const editor = card.locator('details[open]').filter({ has: card.page().getByRole('button', { name: submitLabel, exact: true }) });
  await editor.getByLabel('处理原因').fill(reason);
  await editor.getByRole('button', { name: submitLabel, exact: true }).click();
}

async function checkInvites(a, b, c, guest) {
  await login(a, 'alice');
  await admin(a, '成员与邀请');
  await head(a, '成员邀请').waitFor();
  await guest.goto('/#invite=broken');
  await head(guest, '无法使用这份邀请').waitFor();
  assert.equal(await guest.getByLabel('新口令').count(), 0);
  await a.route('**/invites', async route => {
    assert.equal(route.request().method(), 'POST');
    assert.equal((await route.fetch()).status(), 200);
    await route.abort();
  }, { times: 1 });
  await button(a, '生成邀请链接').click();
  await text(a, /生成结果暂未确认/);
  assert.equal(await button(a, '撤销邀请').count(), 1);
  await button(a, '撤销邀请').click();
  await text(a, '邀请已撤销。');
  const revoked = await issue(a);
  await button(a, '撤销邀请').click();
  await text(a, '邀请已撤销。');
  await guest.goto(revoked);
  await head(guest, '无法使用这份邀请').waitFor();
  assert.equal(await guest.getByLabel('新口令').count(), 0);
  const valid = await issue(a, 2);
  await b.route('**/api/invites/status', route => route.abort(), { times: 1 });
  await b.goto(valid);
  await head(b, '暂时无法核验邀请').waitFor();
  await button(b, '重试核验').click();
  await head(b, '加入私密圈子').waitFor();
  assert.equal(await b.getByRole('navigation').count(), 0);
  await b.getByLabel('圈内昵称').fill('小乙');
  await b.getByLabel('新账号').fill('betty');
  await b.getByLabel('新口令').fill(password);
  await button(b, '创建账号并加入').click();
  await nav(b, '找小事').waitFor();
  assert.equal(await nav(b, '处理队列').count(), 0);
  assert.equal(new URL(b.url()).hash, '');

  await c.goto(valid);
  await disclosure(c, '已有账号？先登录');
  await login(c, 'charlie');
  await button(c, '接受邀请').waitFor();
  assert.equal(await c.getByRole('navigation').count(), 0);
  await call(c, base + '/tasks', undefined, 403);
  await button(c, '接受邀请').click();
  await nav(c, '找小事').waitFor();
  assert.equal(new URL(c.url()).hash, '');
  await guest.goto(valid);
  await head(guest, '无法使用这份邀请').waitFor();
  await call(guest, base + '/tasks', undefined, 401);
  await a.reload();
  await admin(a, '成员与邀请');
  await text(a, '已用完');
  console.log('PASS #1 · 新账号、已有账号、邀请核验重试、无效/用完/撤销、跨圈隔离');
}

async function workflow(a, b, c, deadline) {
  const title = '一段需要在三百二十像素手机上完整显示的请求标题'.repeat(3);
  const privateLink = 'https://example.com/member-material';
  const notes = '只有任务当事人与按需处理的管理员可见的交付原文';
  const request = taskPath(await publish(a, title, deadline(), privateLink));
  assert.equal((await call(a, request + '/claim', {}, 409)).error, 'self_claim');
  assert.equal(await button(a, '认领这件小事').count(), 0);
  await open(b, title);
  await open(c, title);
  assert.equal(await b.getByRole('link', { name: /私密资料/ }).count(), 0);
  await button(b, '认领这件小事').click();
  await b.getByRole('link', { name: /私密资料/ }).waitFor();
  await call(c, request + '/submit', { body: '越权交付' }, 403);
  await deliver(b, notes);
  await call(b, request + '/confirm', {}, 403);
  await mine(a, title);
  await disclosure(a, '需要补充一次');
  await button(a, '发出补充请求').click();
  assert.equal(await a.getByLabel('说明与原验收条件哪里不符').evaluate(input => input.validity.valueMissing), true);
  await a.getByLabel('说明与原验收条件哪里不符').fill('请补一条优先建议。');
  await button(a, '发出补充请求').click();
  await head(a, '按原条件补充一次').waitFor();
  await mine(b, title, '我帮过的');
  await deliver(b, '补充建议：把入口放在首屏。', true);
  await mine(a, title);
  assert.equal(await a.getByText('需要补充一次', { exact: true }).count(), 0);
  await a.route('**/confirm', async route => {
    assert.equal((await route.fetch()).status(), 200);
    await route.abort();
  }, { times: 1 });
  await button(a, '确认完成').click();
  await a.getByRole('alert').filter({ hasText: '连接暂时中断' }).waitFor();
  await button(a, '确认完成').click();
  await head(a, '一起完成了一件小事').waitFor();
  const record = await a.getByText(/^完成记录 #\d+$/).textContent();
  await a.reload();
  await text(a, record);
  await mine(b, title, '我帮过的');
  await text(b, record);
  assert.equal((await call(c, request)).task.deliveries.length, 0);
  assert.equal(await c.getByText(notes, { exact: true }).count(), 0);
  assert.equal((await call(b, request)).thanks, null);
  await disclosure(a, '发一张谢谢卡（选填）');
  await a.getByLabel('想说的话').fill('谢谢你帮我看了首屏。');
  await button(a, '发送感谢').click();
  await head(a, '私密感谢').waitFor();
  const saved = (await call(b, request)).thanks;
  assert.deepEqual((await call(a, request + '/thank', { body: '重试内容' })).thanks, saved);
  assert.equal((await call(c, request)).thanks, null);
  await b.reload();
  await text(b, '谢谢你帮我看了首屏。');
  await button(a, '撤回感谢').click();
  await head(a, '感谢已撤回').waitFor();
  await b.reload();
  await head(b, '一起完成了一件小事').waitFor();
  assert.equal(await b.getByText('谢谢你帮我看了首屏。', { exact: true }).count(), 0);
  console.log('PASS #2 #4 #6 #7 #8 #9 #11 · 主链路、一次补充、确认重试、刷新、隐私、模板和感谢');
  return title;
}

async function moderation(a, b, c, deadline, advance) {
  const race = titleFrom('抢领与举报');
  const request = taskPath(await publish(a, race, deadline()));
  await Promise.all([open(b, race), open(c, race)]);
  await Promise.all([button(b, '认领这件小事').click(), button(c, '认领这件小事').click()]);
  await Promise.all([b, c].map(page => head(page, '填写交付').or(page.locator('#content').getByText(/已(经)?被认领/)).waitFor()));
  const results = await Promise.all([b, c].map(page => page.getByLabel('交付说明').count()));
  assert.equal(results[0] + results[1], 1);
  const loser = results[0] ? c : b;
  const winner = results[0] ? b : c;
  await text(loser, /已(经)?被认领/);
  await deliver(winner, '审核范围内的交付资料');
  const reportNote = '仅举报人和管理员可阅读的举报说明';
  await disclosure(loser, '举报或反馈问题');
  await loser.getByLabel('说明', { exact: true }).fill(reportNote);
  await button(loser, '提交给管理员').click();
  await head(loser, '我的举报 · 等待处理').waitFor();
  assert.equal((await call(winner, request)).my_report, null);
  await admin(a);
  const report = caseFor(a, race, '未处理举报');
  await report.getByText(reportNote, { exact: true }).waitFor();
  await report.locator('summary').getByText('查看必要交付', { exact: true }).click();
  await report.getByText('审核范围内的交付资料', { exact: true }).waitFor();
  await processCase(report, '标记举报已处理', '保存处理结果', '已记录当事人的反馈。');
  await text(a, '举报已标记为已处理。');
  await head(a, '当前没有未处理举报').waitFor();
  await disclosure(winner, '举报或反馈问题');
  await winner.getByLabel('说明', { exact: true }).fill('当事人请求下架这条测试事项。');
  await button(winner, '提交给管理员').click();
  await head(winner, '我的举报 · 等待处理').waitFor();
  await admin(a);
  await processCase(caseFor(a, race, '未处理举报'), '下架请求', '下架请求', '验收用：资料不应继续流通。');
  await text(a, '请求已下架。');
  await head(a, '当前没有未处理举报').waitFor();
  await nav(loser, '我的').click();
  await button(loser, '我的举报').click();
  await button(loser, /查看举报/).click();
  await head(loser, '我的举报 · 已处理').waitFor();
  await text(loser, reportNote);
  assert.equal(await loser.getByText('审核范围内的交付资料', { exact: true }).count(), 0);

  const due = titleFrom('交付超时');
  const openDue = titleFrom('认领超时');
  const claimed = taskPath(await publish(a, due, deadline(120)));
  await publish(a, openDue, deadline(120));
  await open(b, due);
  await button(b, '认领这件小事').click();
  await b.getByLabel('交付说明').fill('已经超过截止时间的旧交付。');
  await open(c, openDue);
  await advance(180);
  await button(c, '认领这件小事').click();
  await head(c, '等待发起者重新开放').waitFor();
  await button(b, '提交交付').click();
  await text(b, '交付已超时，请联系圈子管理员处理。');
  await admin(a);
  const late = caseFor(a, due);
  await late.getByText('交付已超时', { exact: true }).waitFor();
  await processCase(late, '释放占位，等待发起者重开', '释放占位，等待发起者重开', '确认超时，释放原占位。');
  await text(a, '已释放占位。');
  await mine(a, due);
  assert.equal(await button(a, '保留原截止并开放').count(), 0);
  await a.getByLabel(/新的截止时间/).fill(deadline());
  await button(a, '按新期限重新开放').click();
  await text(a, '已重新开放。');
  await call(b, claimed + '/submit', { body: '原认领作废' }, 403);
  await open(c, due);
  await button(c, '认领这件小事').click();
  await deliver(c, '跨过超时重开后的新交付。');
  console.log('PASS #3 #5 #7 · 同时抢领、旧按钮超时、释放重开、举报下架和回查');
  return due;
}

async function offersAndSummary(a, b, c, deadline) {
  await nav(b, '找小事').click();
  await button(b, '我能帮什么').click();
  await disclosure(b, '设置我的供给卡');
  await b.getByLabel('我能帮忙的方向').fill('用自己手机试一个流程');
  await b.getByLabel('我能帮到的边界').fill('只走一个路径。');
  await b.getByLabel('有效天数').fill('1');
  await button(b, '保存并展示供给卡').click();
  await head(b, '用自己手机试一个流程').waitFor();
  await nav(a, '找小事').click();
  await button(a, '我能帮什么').click();
  await a.getByLabel('帮忙分类').selectOption('pitch');
  await head(a, '这个分类目前没有供给卡').waitFor();
  await a.getByLabel('帮忙分类').selectOption('playtest');
  await button(a, '带着这项能力写个请求').click();
  assert.equal(await a.locator('[name=category]').inputValue(), 'playtest');
  assert.equal(await a.locator('[name=title]').inputValue(), '');
  const title = titleFrom('第三人认领');
  await publish(a, title, deadline(), null, false);
  await open(c, title);
  await button(c, '认领这件小事').click();
  await c.getByLabel('交付说明').waitFor();
  await b.locator('summary').getByText(/我的供给卡 · 展示中/).click();
  await button(b, '撤下').click();
  await text(b, '供给卡已撤下。');
  await deliver(c, '供给卡撤下后依然可交付。');

  async function seedCompleted(author, helper, title, source = 'self') {
    const created = await call(author, base + '/tasks', {
      title, outcome: '合成结果', criteria: '给一句建议', minutes: 10, category: 'other', deadline: deadline(), source, intent: 'publish',
      request_key: randomBytes(16).toString('hex'),
    });
    const request = taskPath(created.task.id);
    await call(helper, request + '/claim', {});
    await call(helper, request + '/submit', { body: '用于验证汇总的私密原文' });
    await call(author, request + '/confirm', {});
    return request;
  }
  await seedCompleted(b, c, titleFrom('自然换角色'));
  await seedCompleted(c, a, titleFrom('主持人促成的换角色'));
  await mine(c, titleFrom('主持人促成的换角色'));
  await nav(a, '我的').click();
  await button(a, '我帮过的').click();
  await a.locator('.task-card').filter({ has: head(a, titleFrom('主持人促成的换角色'), 3) }).getByRole('button').click();
  await disclosure(a, '记录试点来源（管理员）');
  await a.getByLabel('认领来源').selectOption('host');
  await a.getByLabel('主持人累计分钟').fill('8');
  await button(a, '保存试点记录').click();
  await text(a, '试点记录已更新。');
  await seedCompleted(b, a, titleFrom('排除演示'), 'demo');
  await admin(a, '试点记录');
  await disclosure(a, '查看试点汇总');
  await text(a, /排除演示 1 件/);
  const download = a.waitForEvent('download');
  await button(a, '下载汇总 JSON').click();
  const stream = await (await download).createReadStream();
  let serialized = '';
  for await (const chunk of stream) serialized += chunk;
  const summary = JSON.parse(serialized);
  assert.equal(summary.natural.role_changes, 1);
  assert.equal(summary.host.role_changes, 1);
  assert.equal(summary.demo_excluded, 1);
  assert.equal(summary.host_minutes, 8);
  assert(!serialized.includes('私密原文'));
  await disclosure(a, '操作审计');
  assert.equal(await a.getByText(/仅举报人和管理员可阅读|用于验证汇总的私密原文|验收用：资料不应继续流通/).count(), 0);
  console.log('PASS #7 #10 #12 · 供给撤下、第三人交付、两种角色转换、演示排除与 JSON');
}

async function aging(a, b, c, guest, advance, due) {
  await admin(a, '成员与邀请');
  await a.getByLabel('有效天数').fill('1');
  const expires = await issue(a);
  await nav(b, '找小事').click();
  await button(b, '我能帮什么').click();
  await disclosure(b, '我的供给卡 · 已撤下');
  await b.getByLabel('有效天数').fill('1');
  await button(b, '保存并展示供给卡').click();
  await head(b, '用自己手机试一个流程').waitFor();
  await advance(49 * hour);
  for (const [page, user] of [[a, 'alice'], [b, 'betty'], [c, 'charlie']]) {
    await page.goto('/');
    await login(page, user);
    await nav(page, '找小事').waitFor();
  }
  await guest.goto(expires);
  await head(guest, '无法使用这份邀请').waitFor();
  await nav(a, '找小事').click();
  await button(a, '我能帮什么').click();
  await head(a, '这个分类目前没有供给卡').waitFor();
  await admin(a);
  const waiting = caseFor(a, due);
  await waiting.getByText('待确认超过 48 小时', { exact: true }).waitFor();
  await processCase(waiting, '关闭并标为未确认', '关闭并标为未确认', '按测试规则关闭超过 48 小时的确认。');
  await text(a, '已关闭，未记为完成。');
  await mine(a, due);
  await text(a, '已关闭未确认');
  assert.equal(await head(a, '一起完成了一件小事').count(), 0);

  await nav(b, '我的').click();
  await disclosure(b, '圈子设置');
  b.once('dialog', dialog => dialog.accept());
  await button(b, '退出这个圈子').click();
  await head(b, '等待加入圈子').waitFor();
  await call(b, base + '/tasks', undefined, 403);
  console.log('PASS #1 #6 #10 · 邀请和供给到期、超过 48 小时的管理员关闭、退出立即失权');

  await admin(a, '成员与邀请');
  const member = a.locator('.row').filter({ has: a.getByText('charlie', { exact: true }) });
  a.once('dialog', dialog => dialog.accept());
  await member.getByRole('button', { name: '设为管理员' }).click();
  await text(a, '已更新成员角色。');
  await c.reload();
  await nav(c, '处理队列').waitFor();
  await admin(a, '试点记录');
  await disclosure(a, '结束试点');
  a.once('dialog', dialog => dialog.accept());
  await button(a, '结束这个圈子的试点').click();
  await text(a, '试点已结束。');
  await nav(a, '发个请求').click();
  await head(a, '这个圈子的试点已结束').waitFor();
  console.log('PASS 管理员角色交接与结束试点后的界面');
}

async function main() {
  await mkdir(scratch, { recursive: true });
  const folder = await mkdtemp(path.join(scratch, 'frontend-prd-'));
  let server, browser;
  const errors = [];
  let now = Math.floor(Date.now() / 1000);
  const deadline = (seconds = 4 * hour) => new Date((now + seconds + 8 * hour) * 1000).toISOString().slice(0, 16);
  try {
    await writeFile(path.join(folder, 'clock'), String(now));
    server = spawn(process.env.PILOT_PYTHON || 'python', ['-u', '-c', fixture, folder, password], { cwd: root, stdio: ['ignore', 'pipe', 'inherit'] });
    const port = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('本地服务启动超时')), 10000);
      server.once('error', error => { clearTimeout(timeout); reject(error); });
      server.once('exit', code => { clearTimeout(timeout); reject(new Error('本地服务提前退出 ' + code)); });
      server.stdout.once('data', chunk => { clearTimeout(timeout); resolve(chunk.toString().trim()); });
    });
    browser = await chromium.launch({ executablePath: process.env.PILOT_CHROME || undefined });
    const pages = await Promise.all([320, 390, 390, 390].map(async width => {
      const page = await browser.newPage({ baseURL: 'http://127.0.0.1:' + port, isMobile: true, hasTouch: true, viewport: { width, height: 820 } });
      page.on('pageerror', error => errors.push(error.message));
      await page.clock.setFixedTime(new Date(now * 1000));
      return page;
    }));
    const [a, b, c, guest] = pages;
    const advance = async seconds => {
      now += seconds;
      await writeFile(path.join(folder, 'clock'), String(now));
      await Promise.all(pages.map(page => page.clock.setFixedTime(new Date(now * 1000))));
    };
    await a.goto('/');
    await checkInvites(a, b, c, guest);
    await workflow(a, b, c, deadline);
    const due = await moderation(a, b, c, deadline, advance);
    await offersAndSummary(a, b, c, deadline);
    await aging(a, b, c, guest, advance, due);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    if (server?.pid && server.exitCode === null) { const exited = once(server, 'exit'); server.kill(); await exited; }
    assert.equal(path.dirname(folder), scratch);
    await rm(folder, { recursive: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });

