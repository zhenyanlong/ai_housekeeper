import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const dir = mkdtempSync(join(tmpdir(), 'hk-api-'));
const setupCode = randomBytes(20).toString('hex');
const password = randomBytes(20).toString('hex');
let server, base, owner, member, family;
async function send(path, cookie, body, expected=200, method=body ? 'POST':'GET') {
  const response = await fetch(base + '/api/' + path, {
    method, headers: { 'X-Housekeeper':'web', ...(cookie && {cookie}), ...(body && {'Content-Type':'application/json'}) },
    body: body && JSON.stringify(body), signal: AbortSignal.timeout(4000),
  });
  const data = await response.json();
  assert.equal(response.status, expected, path + ' ' + (data.error || response.status));
  const header = response.headers.get('set-cookie');
  if (header) {
    assert.match(header, /HttpOnly; SameSite=Strict; Secure/);
    assert.doesNotMatch(JSON.stringify(data), /[a-f0-9]{48}/);
  }
  return { ...data, cookie:header?.split(';')[0] };
}
before(async () => {
  server = spawn(process.execPath, ['--experimental-sqlite', fileURLToPath(new URL('../dist/index.js', import.meta.url))], {
    windowsHide:true, env: { ...process.env, DATA_DIR:dir, DEFAULT_DEEPSEEK_API_KEY:'', DEFAULT_DEEPSEEK_BASE_URL:'https://api.deepseek.com',
      HOST:'127.0.0.1', PORT:'0', SETUP_CODE:setupCode, NODE_ENV:'production', DEMO_MODE:'1',LOCAL_ONLY:'1',
      ENCRYPTION_SECRET:randomBytes(32).toString('hex') },
  });
  const output = await Promise.race([once(server.stdout, 'data'), once(server,'exit').then(()=>{throw Error('Startup failure')}),
    new Promise((_, reject) => setTimeout(()=>reject(Error('Startup timeout')), 10000).unref())]);
  base = output[0].toString().match(/http:\/\/127\.0\.0\.1:\d+/)[0];
});
after(async () => {
  if (server?.exitCode === null) { const exit = once(server,'exit'); server.kill(); await exit; }
  rmSync(dir, {force:true,recursive:true});
});
test('production requires an initial setup code and then an invitation', async () => {
  const info = await send('bootstrap');
  assert.equal(info.demo,false);
  assert.ok(info.localOnly);
  assert.equal(info.requiresSetupCode,true);
  await send('auth/register',null,{username:'owner',password},403);
  const res = await send('auth/register',null,{username:'owner',password,setupCode});
  family = res.families[0];
  owner = res.cookie;
  assert.ok(family.inviteCode);
  assert.equal((await send('bootstrap')).canCreate,false);
  await send('auth/register',null,{username:'second',password,setupCode},403);
  const registration = await send('auth/register',null,{username:'member',password,inviteCode:family.inviteCode});
  assert.equal(registration.families[0].inviteCode,'');
  member = registration.cookie;
});
test('family policies and private conversations', async () => {
  await send('progress',null,null,401);
  await send('family/verify-key',member,{},403);
  await send('family/settings',member,{name:'other'},403,'PATCH');
  await send('family/settings',owner,{apiKey:'not-a-real-key'},403,'PATCH');
  await send('family/verify-key',owner,{},403);
  await send('family/repo/export',member,{},403);
  const conv = await send('conversations',owner,{scope:'private'});
  await send('conversations/'+conv.id+'/messages',owner,{content:'我对样本花粉过敏'});
  await send('conversations/'+conv.id+'/messages',member,null,404);
  assert.equal((await send('memories',member)).memories.length,0);
  assert.equal((await send('conversations',member)).conversations.length,1);
  assert.equal((await send('progress',member)).runtimeHealth.stats.userCount,2);
});
test('household export includes attachments and shared messages only',async () => {
  const main = (await send('conversations',member)).conversations[0];
  const reply = await send('conversations/'+main.id+'/messages',member,{content:'家庭共享测试消息'});
  assert.equal(reply.assistantMessage.senderName, '鲸鱼娘管家');
  const history = await send('conversations/'+main.id+'/messages',member);
  assert.equal(history.messages.at(-1).senderName, '鲸鱼娘管家');
  writeFileSync(join(dir,'families',family.id,'attachments','abc.bin'),Buffer.from([0,19,255]));
  const backup = await send('family/repo/export',owner,{});
  assert.deepEqual(Buffer.from(backup.attachments[0].base64,'base64'),Buffer.from([0,19,255]));
  assert.ok(backup.messages.some(m=>m.content==='家庭共享测试消息'));
  assert.ok(!JSON.stringify(backup).includes('样本花粉'));
  assert.ok(!JSON.stringify(backup).includes(family.inviteCode));
  assert.ok((await send('family/repo/files',member)).files.every(f=>!f.relativePath.startsWith('exports/')));
});
test('partial inventory update keeps expiry, explicit null clears it',async()=>{
  const item = await send('inventory',owner,{name:'牛奶',quantity:2,expiresAt:'2030-01-01'});
  await send('inventory/'+item.id,member,{quantity:1},200,'PATCH');
  assert.equal((await send('inventory',owner)).items[0].expiresAt,'2030-01-01');
  await send('inventory/'+item.id,owner,{expiresAt:null},200,'PATCH');
  assert.equal((await send('inventory',owner)).items[0].expiresAt,null);
  await send('inventory',owner,{name:'足量物品',quantity:10});
  const shared = (await send('conversations',member)).conversations[0];
  const answer = await send('conversations/'+shared.id+'/messages',member,{content:'需要补货吗？'});
  assert.match(answer.assistantMessage.content,/牛奶/);
  assert.doesNotMatch(answer.assistantMessage.content,/足量物品/);
  await send('inventory',owner,{name:'test',quantity:-1},400);
});
test('schedule timezone, validation and repeat updates',async()=>{
  const s = await send('schedules',member,{title:'晚餐',dueAt:'2030-05-01T18:00',repeatRule:'daily'});
  assert.equal((await send('schedules',owner)).schedules[0].dueAt,'2030-05-01T10:00:00.000Z');
  await send('schedules/'+s.id,owner,{status:'done',repeatRule:'monthly'},200,'PATCH');
  assert.equal((await send('schedules',owner)).schedules[0].repeatRule,'monthly');
  await send('schedules',member,{title:'invalid',dueAt:'2030-02-30'},400);
  await send('cron-tasks',member,{name:'test',prompt:'invalid',cronExpr:'75 39 * * *'},400);
});
test('SSE and HTTP sessions end on logout, switching family isolates data',async()=>{
  await send('families',owner,{name:'另一个家'});
  assert.deepEqual((await send('inventory',owner)).items,[]);
  assert.equal((await send('progress',owner)).runtimeHealth.stats.userCount,1);
  await send('families/switch',owner,{familyId:family.id});
  const stream = await fetch(base+'/api/events',{headers:{cookie:owner},signal:AbortSignal.timeout(5000)});
  const reader = stream.body.getReader();
  assert.match(new TextDecoder().decode((await reader.read()).value),/connected/);
  await send('auth/logout',owner,{});
  assert.ok((await reader.read()).done);
  await send('me',owner,null,401);
  assert.ok((await send('auth/login',null,{username:'owner',password})).cookie);
});
