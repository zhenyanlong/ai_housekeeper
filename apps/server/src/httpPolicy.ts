import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { CONFIG } from './config.js';
import { db } from './db.js';

export function bootstrap() {
  return {
    demo: CONFIG.demo,
    localOnly: CONFIG.localOnly,
    canCreate: !CONFIG.production || !db.prepare('SELECT 1 FROM families LIMIT 1').get(),
    requiresSetupCode: CONFIG.production,
  };
}
export function validSetupCode(input: unknown) {
  if (!CONFIG.production) return true;
  if (!bootstrap().canCreate || typeof input !== 'string' || CONFIG.setupCode.length < 20) return false;
  const code = Buffer.from(input.trim());
  const expected = Buffer.from(CONFIG.setupCode);
  return code.length === expected.length && timingSafeEqual(code, expected);
}

export function inviteCode() {
  return randomBytes(8).toString('hex').toUpperCase();
}

export function setCookie(reply: FastifyReply, token: string) {
  const flags = '; Path=/; HttpOnly; SameSite=Strict' + (CONFIG.production ? '; Secure' : '');
  reply.header('Set-Cookie', 'hk_session=' + token + flags + '; Max-Age=' + (token ? 2592000 : 0));
}

export function applyPolicy(app: FastifyInstance) {
  const requests = new Map<string, { reset: number; count: number }>();
  const clean = setInterval(() => {
    for (const [key, value] of requests) if (value.reset <= Date.now()) requests.delete(key);
  }, 60_000);
  clean.unref();
  app.addHook('onClose', async () => { clearInterval(clean); });
  app.setErrorHandler((error, _req, reply) => {
    const status = (error as {statusCode?: number}).statusCode;
    if (status && status >= 400 && status < 500) {
      reply.code(status).send({ error: status === 413 ? '文件或请求过大' : '请求参数不正确' });
      return;
    }
    console.error('Request failed', error instanceof Error ? error.name : 'unknown');
    reply.code(500).send({ error: '服务暂时无法完成请求，请稍后再试' });
  });
  app.addHook('onRequest', async (req, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' http://127.0.0.1:3199; media-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'");
    reply.header('Cache-Control', req.url.startsWith('/api/') ? 'no-store' : 'no-cache');
    if (!req.url.startsWith('/api/')) return;
    if (req.headers['sec-fetch-site'] === 'cross-site' ||
       (!['GET','HEAD'].includes(req.method) && req.headers['x-housekeeper'] !== 'web' && !req.headers.authorization)) {
      return reply.code(403).send({error: '请从应用内发起请求'});
    }
    const path = req.url.split('?')[0];
    const sensitive = /^\/api\/(auth\/(login|register)|family\/(verify-key|repo\/export)|families\/join)$/.test(path);
    if (sensitive) {
      const key = req.ip + '|' + path;
      const now = Date.now();
      let slot = requests.get(key);
      if (!slot || slot.reset <= now) {
        slot = {reset: now + 60000, count: 0};
        requests.set(key, slot);
      }
      if (++slot.count > 12) return reply.code(429).send({error:'操作频繁，请稍后重试'});
    }
  });
}
