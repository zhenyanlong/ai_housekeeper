import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const testDir = mkdtempSync(join(tmpdir(), 'housekeeper-engine-'));
Object.assign(process.env, {
  DATA_DIR: testDir, NODE_ENV: 'test', DEMO_MODE: '0', LOCAL_ONLY: '0', DEFAULT_DEEPSEEK_API_KEY: '',
  DEFAULT_DEEPSEEK_BASE_URL: 'https://model.example.invalid', DEFAULT_DEEPSEEK_MODEL: 'test-model',
  ENCRYPTION_SECRET: 'for-test-only-0000000000000000000000',
});
const originalFetch = globalThis.fetch;
const { CONFIG, encryptSecret } = await import('../dist/config.js');
assert.equal(CONFIG.dataDir, testDir);
const { db, initDatabase } = await import('../dist/db.js');
const { executeHousekeeperTool, runHousekeeperAgent, runDreamingOrganizer, verifyDeepSeekKey, monthStartUtc } =
  await import('../dist/aiEngine.js');
const { processDueSchedules, runSingleCronTask } = await import('../dist/scheduler.js');
const { addSseClient, removeSseClient } = await import('../dist/events.js');
const { normalizeDueAt, normalizeRepeat, matchesCron, isValidCron } = await import('../dist/scheduleTime.js');
initDatabase();

after(() => {
  globalThis.fetch = originalFetch;
  db.close();
  rmSync(testDir, { recursive: true, force: true });
});

const calls = [];
const responses = [];
const agent = (text, scope = 'private') => {
  db.prepare(`INSERT INTO messages (id, conversation_id, family_id, role, content, created_at)
    VALUES (?, ?, 'f', 'user', ?, ?)`).run(crypto.randomUUID(), scope, text, new Date().toISOString());
  return runHousekeeperAgent({
    userId: 'u', userName: '测试员', familyId: 'f', conversationId: scope, scope,
    userMessage: text, useReasoner: true,
  });
};
function useModel(budget = 2_000_000) {
  db.prepare('UPDATE families SET deepseek_api_key_enc = ?, monthly_token_budget = ?')
    .run(encryptSecret('test-key'), budget);
}
function completion(message) {
  return Response.json({
    choices: [{ message: { role: 'assistant', ...message } }],
    usage: { prompt_tokens: 20, completion_tokens: 3, total_tokens: 23 },
  });
}
const count = table => db.prepare('SELECT count(*) AS n FROM ' + table).get().n;

beforeEach(() => {
  calls.length = 0;
  responses.length = 0;
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options, payload: options.body ? JSON.parse(options.body) : null });
    if (!responses.length) throw new Error('unexpected request');
    return responses.shift();
  };
  db.exec('DELETE FROM families; DELETE FROM usage_logs; DELETE FROM notifications;');
  db.prepare(`INSERT INTO families (id, name, invite_code, deepseek_base_url, default_model, created_at)
    VALUES ('f', '测试家庭', 'invite', ?, ?, ?)`).run(CONFIG.defaultDeepSeekBaseUrl, CONFIG.defaultModel, new Date().toISOString());
  for (const scope of ['private', 'family']) {
    db.prepare(`INSERT INTO conversations (id, family_id, scope, owner_user_id, title, created_at, updated_at)
      VALUES (?, 'f', ?, 'u', '测试会话', '', '')`).run(scope, scope);
  }
});

test('private local chat cannot write shared records or leak through nightly summaries', async () => {
  for (const text of ['请记住我的密码是ABC', '明天9点提醒我买菜', '买了3瓶洗洁精放厨房']) {
    const result = await agent(text);
    assert.equal(result.toolActions.length, 0);
    assert.match(result.content, /私密/);
  }
  assert.equal(count('inventory_items') + count('memories') + count('schedules'), 0);
  await agent('记住下次聚会计划', 'family');
  const summary = await runDreamingOrganizer('f');
  assert.match(summary.summary, /聚会计划/);
  assert.doesNotMatch(summary.summary, /密码|买菜|洗洁精/);
  assert.equal((await runDreamingOrganizer('f')).addedCount, 0);
  assert.equal(calls.length, 0);
});

test('private model requests expose only read tools and block unsolicited writes', async () => {
  useModel();
  responses.push(completion({ tool_calls: [{
    id: 'abc', function: { name: 'save_family_memory', arguments: '{"title":"x","content":"x"}' },
  }] }));
  const result = await agent('hello');
  assert.match(result.content, /私密/);
  assert.equal(count('memories'), 0);
  assert.equal(result.tokensUsed, 23);
  assert.equal(calls[0].options.redirect, 'error');
  assert.equal(calls[0].payload.thinking.type, 'enabled');
  assert.deepEqual(calls[0].payload.tools.map(t => t.function.name).sort(),
    ['list_upcoming_schedules', 'query_inventory', 'search_family_memory']);
});

test('local restocking increments quantity and preserves existing inventory details', async () => {
  executeHousekeeperTool('f', '测试员', 'add_or_update_inventory', {
    name: '橙汁', quantity: 2, category: '食品', unit: '瓶', location: '厨房', expires_at: '2028-01-01',
  });
  await agent('买了3瓶橙汁放在厨房', 'family');
  const result = await agent('家里的橙汁放哪了？');
  assert.match(result.content, /5瓶/);
  assert.match(result.content, /食品/);
  assert.match(result.content, /2028-01-01/);
  assert.match(executeHousekeeperTool('f', '测试员', 'add_or_update_inventory', {
    name: '橙汁', quantity: 1, expires_at: '2028-02-30',
  }), /错误/);
  assert.equal(db.prepare('SELECT quantity FROM inventory_items').get().quantity, 5);
  await agent('今天有什么日程？', 'family');
  assert.equal(count('schedules'), 0);
  await agent('明天下午3点半提醒妈妈拿快递', 'family');
  assert.match(db.prepare('SELECT due_at FROM schedules').get().due_at, /T07:30:00.000Z$/);
});

test('budget and endpoint checks run before network IO', async () => {
  useModel(1);
  assert.match((await agent('hello')).content, /Token/);
  assert.equal((await verifyDeepSeekKey('https://other.invalid', 'test-key')).ok, false);
  assert.equal(calls.length, 0);
  assert.equal(monthStartUtc(new Date('2026-01-31T16:01Z')), '2026-01-31T16:00:00.000Z');
});

test('usage is persisted for completed rounds even if the next model request fails', async () => {
  useModel();
  responses.push(completion({ tool_calls: [{
    id: 'abc', function: { name: 'query_inventory', arguments: '{}' },
  }] }), new Response('internal-debug-string', { status: 429 }));
  const result = await agent('查库存');
  assert.equal(calls.length, 2);
  assert.equal(result.tokensUsed, 23);
  assert.equal(db.prepare('SELECT total_tokens n FROM usage_logs').get().n, 23);
  assert.match(result.content, /429/);
  assert.doesNotMatch(result.content, /internal-debug-string/);
});

test('Beijing wall-clock conversion and numeric cron matching', () => {
  assert.equal(normalizeDueAt('2026-03-01T08:01'), '2026-03-01T00:01:00.000Z');
  assert.equal(normalizeDueAt('2026-03-01T09:01:30+09:00'), '2026-03-01T00:01:30.000Z');
  assert.throws(() => normalizeDueAt('2026-02-29T03:00'));
  assert.throws(() => normalizeRepeat('daily', 0));
  assert.equal(matchesCron('*/15 7-9 * * 1,7', new Date('2026-02-28T23:30Z')), true);
  assert.equal(matchesCron('30 7 * * 1-5', new Date('2026-02-28T23:30Z')), false);
  for (const invalid of ['* * *', '60 * * * *', '*/0 * * * *', 'bad']) assert.equal(isValidCron(invalid), false);
});

test('single and recurring notifications survive offline time and retain month-end anchors', () => {
  for (const repeat_rule of ['none', 'daily', 'weekly', 'custom_days', 'monthly']) {
    executeHousekeeperTool('f', '测试员', 'create_schedule', {
      title: repeat_rule, due_at: '2027-01-31T00:15:00+08:00', repeat_rule,
      repeat_interval: repeat_rule === 'custom_days' ? 3 : 1,
    });
  }
  assert.equal(processDueSchedules(new Date('2027-01-30T16:14Z')), 0);
  const now = new Date('2027-02-01T16:15Z');
  assert.equal(processDueSchedules(now), 5);
  assert.equal(processDueSchedules(now), 0);
  assert.equal(count('notifications'), 5);
  const due = rule => db.prepare('SELECT due_at AS due FROM schedules WHERE repeat_rule = ?').get(rule).due;
  assert.equal(due('daily'), '2027-02-02T16:15:00.000Z');
  assert.equal(due('custom_days'), '2027-02-02T16:15:00.000Z');
  assert.equal(due('weekly'), '2027-02-06T16:15:00.000Z');
  assert.equal(due('monthly'), '2027-02-27T16:15:00.000Z');
  const events = [];
  addSseClient({ id: 'client', familyId: 'f', userId: 'u', token: 'test', res: { write: data => events.push(data) } });
  try {
    assert.equal(processDueSchedules(new Date('2027-02-27T16:15Z')), 4);
    assert.equal(due('monthly'), '2027-03-30T16:15:00.000Z');
    assert.equal(events.filter(e => e.includes('event: notification') && e.includes('scheduleId')).length, 4);
  } finally {
    removeSseClient('client');
  }
});

test('scheduled prompts use the configured model, local tasks state their limits', async () => {
  const prompt = '仅汇总需要补货的物资';
  db.prepare(`INSERT INTO cron_tasks (id, family_id, name, cron_expr, prompt, created_at)
    VALUES ('task', 'f', '测试任务', '0 8 * * *', ?, '')`).run(prompt);
  const local = await runSingleCronTask('task');
  assert.equal(local.ok, true);
  assert.match(local.result, /本地模式/);
  assert.doesNotMatch(local.result, /近期家庭日程/);
  useModel();
  responses.push(completion({ content: '暂无需采购物资' }));
  const answer = await runSingleCronTask('task');
  assert.equal(answer.result, '暂无需采购物资');
  assert.equal(calls[0].payload.messages.at(-1).content, prompt);
  assert.equal(count('notifications'), 2);
  assert.equal(count('usage_logs'), 1);
});
