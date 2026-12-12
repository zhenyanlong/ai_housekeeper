import { CONFIG, decryptSecret, newId, trustedBaseUrl } from './config.js';
import { db } from './db.js';
import { beijingDate, normalizeDueAt } from './scheduleTime.js';

export interface FamilyAiConfig {
  id: string;
  name: string;
  apiKey: string;
  baseUrl: string;
  model: string;
}

export function getFamilyAiConfig(familyId: string): FamilyAiConfig | null {
  const row = db.prepare(
    'SELECT id, name, deepseek_api_key_enc, deepseek_base_url, default_model FROM families WHERE id = ?'
  ).get(familyId) as {
    id: string;
    name: string;
    deepseek_api_key_enc: string;
    deepseek_base_url: string;
    default_model: string;
  } | undefined;
  if (!row) return null;
  if (CONFIG.localOnly) return {id:row.id, name:row.name, apiKey:'', baseUrl:CONFIG.defaultDeepSeekBaseUrl, model:CONFIG.defaultModel};
  const key = decryptSecret(row.deepseek_api_key_enc);
  if (row.deepseek_api_key_enc && !key) {
    throw Object.assign(new Error('无法解密已保存的家庭密钥'), { statusCode: 400 });
  }
  return {
    id: row.id,
    name: row.name,
    apiKey: key,
    baseUrl: trustedBaseUrl(row.deepseek_base_url || CONFIG.defaultDeepSeekBaseUrl),
    model: row.default_model === 'deepseek-reasoner' ? 'deepseek-v4-pro'
      : !row.default_model || row.default_model === 'deepseek-chat' ? CONFIG.defaultModel : row.default_model,
  };
}

function describeFailure(status: number): string {
  const reason = status === 401 || status === 403 ? '请检查 API Key 和模型权限'
    : status === 402 ? '请检查账户余额'
    : status === 429 ? '调用频率受限，请稍后再试'
    : status >= 500 ? '服务暂时不可用，请稍后再试'
    : '请检查模型和服务配置';
  return 'DeepSeek 请求失败（HTTP ' + status + '），' + reason + '。';
}

function networkFailure(error: unknown): string {
  return error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name)
    ? 'DeepSeek 请求超时，请稍后再试。' : 'DeepSeek 连接失败或返回了无效数据，请检查服务配置。';
}

export async function verifyDeepSeekKey(
  baseUrl: string,
  apiKey: string
): Promise<{ ok: boolean; models?: string[]; error?: string }> {
  if (CONFIG.localOnly) return {ok:false,error:'当前服务仅使用本地规则'};
  if (!apiKey.trim()) return { ok: false, error: '请提供 API Key' };
  try {
    const res = await fetch(trustedBaseUrl(baseUrl) + '/models', {
      headers: { Authorization: 'Bearer ' + apiKey },
      signal: AbortSignal.timeout(10000),
      redirect: 'error',
    });
    if (!res.ok) return { ok: false, error: describeFailure(res.status) };
    const body = await res.json() as { data?: Array<{ id: string }> };
    if (!Array.isArray(body.data)) return { ok: false, error: '未收到有效的模型列表' };
    return { ok: true, models: body.data.map(m => m.id).filter(id => typeof id === 'string') };
  } catch (error) {
    return { ok: false, error: networkFailure(error) };
  }
}

interface ModelMessage {
  role: string;
  content?: string | null;
  reasoning_content?: string | null;
  tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }>;
}

interface Completion {
  choices?: Array<{ message?: ModelMessage; finish_reason?: string }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
}

// The service runs as one Node process. Reserve the in-flight request's
// allowance synchronously so overlapping family requests cannot reuse it.
const pending = new Map<string, number>();

export function monthStartUtc(now = new Date()): string {
  return normalizeDueAt(beijingDate(now).toISOString().slice(0, 7) + '-01');
}

function tokenCount(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

export async function complete(
  cfg: FamilyAiConfig,
  userId: string,
  request: { messages: object[]; tools?: object[]; thinking: { type: 'enabled' | 'disabled' } }
): Promise<{ tokens: number; message?: ModelMessage; error?: string }> {
  const date = new Date();
  const month = monthStartUtc(date);
  const key = cfg.id + ':' + month;
  const budget = db.prepare(
    `SELECT monthly_token_budget - (
       SELECT COALESCE(SUM(total_tokens), 0) FROM usage_logs WHERE family_id = ? AND created_at >= ?
     ) AS remaining FROM families WHERE id = ?`
  ).get(cfg.id, month, cfg.id) as { remaining: number } | undefined;
  const reserved = pending.get(key) ?? 0;
  // UTF-8 bytes conservatively estimate the prompt until provider usage arrives.
  const promptEstimate = Buffer.byteLength(JSON.stringify(request));
  const available = Math.floor((budget?.remaining ?? 0) - reserved - promptEstimate);
  if (available <= 0) {
    return { tokens: 0, error: '本月家庭 Token 余额不足以处理本次请求，请稍后再试或联系户主调整预算。' };
  }
  const maxTokens = Math.min(available, 8192);
  const hold = promptEstimate + maxTokens;
  pending.set(key, reserved + hold);
  try {
    let data: Completion;
    try {
      const base = trustedBaseUrl(cfg.baseUrl);
      const response = await fetch(base + '/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.apiKey },
        body: JSON.stringify({ model: cfg.model, ...request, max_tokens: maxTokens }),
        signal: AbortSignal.timeout(60_000),
        redirect: 'error',
      });
      if (!response.ok) return { tokens: 0, error: describeFailure(response.status) };
      data = await response.json() as Completion;
    } catch (error) {
      return { tokens: 0, error: networkFailure(error) };
    }

    const choice = data?.choices?.[0];
    const msg = choice?.message;
    const prompt = tokenCount(data?.usage?.prompt_tokens);
    const output = tokenCount(data?.usage?.completion_tokens);
    const tokens = Math.max(prompt + output, tokenCount(data?.usage?.total_tokens));
    if (tokens > 0) {
      db.prepare(
        `INSERT INTO usage_logs
         (id, family_id, user_id, model, prompt_tokens, completion_tokens, total_tokens, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(newId('usg'), cfg.id, userId, cfg.model, prompt, output, tokens, date.toISOString());
    }
    if (choice?.finish_reason === 'length' || choice?.finish_reason === 'insufficient_system_resource') {
      return { tokens, error: '模型回复被截断，请缩短问题或稍后重试。' };
    }
    if (!msg || msg.role !== 'assistant' ||
        (msg.content != null && typeof msg.content !== 'string') ||
        (msg.tool_calls != null && !Array.isArray(msg.tool_calls)) ||
        (!msg.content && !msg.tool_calls?.length)) {
      return { tokens, error: '未收到有效的模型回复，请稍后重试。' };
    }
    return { tokens, message: msg };
  } finally {
    const remaining = (pending.get(key) ?? 0) - hold;
    if (remaining > 0) pending.set(key, remaining);
    else pending.delete(key);
  }
}
