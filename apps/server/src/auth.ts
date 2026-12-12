import crypto from 'node:crypto';
import type { FastifyRequest, FastifyReply } from 'fastify';
import { db } from './db.js';
import { CONFIG, decryptSecret, maskApiKey } from './config.js';
import type { FamilySummary, UserProfile } from '@housekeeper/shared';

export interface AuthContext {
  token: string;
  user: UserProfile;
  activeFamilyId: string;
  activeRole: 'owner' | 'member';
}

export function createSession(userId: string, activeFamilyId: string): string {
  const token = crypto.randomBytes(24).toString('hex');
  const expiresAt = new Date(Date.now() + 30 * 86400_000).toISOString();
  db.prepare(
    `INSERT INTO sessions (token, user_id, active_family_id, expires_at) VALUES (?, ?, ?, ?)`
  ).run(token, userId, activeFamilyId, expiresAt);
  return token;
}

export function getAuthFromRequest(req: FastifyRequest): AuthContext | null {
  const header = req.headers.authorization || '';
  const cookie = req.headers.cookie?.match(/(?:^|;\s*)hk_session=([0-9a-f]{48})(?:;|$)/);
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : cookie?.[1];
  if (!token) return null;

  const row = db
    .prepare(
      `SELECT s.token, s.active_family_id, s.expires_at,
              u.id as user_id, u.username, u.display_name, u.avatar_emoji, u.elder_mode,
              fm.role
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       JOIN family_members fm ON fm.family_id = s.active_family_id AND fm.user_id = u.id
       WHERE s.token = ?`
    )
    .get(token) as
    | {
        token: string;
        active_family_id: string;
        expires_at: string;
        user_id: string;
        username: string;
        display_name: string;
        avatar_emoji: string;
        elder_mode: number;
        role: 'owner' | 'member';
      }
    | undefined;

  if (!row) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    return null;
  }

  return {
    token: row.token,
    user: {
      id: row.user_id,
      username: row.username,
      displayName: row.display_name,
      avatarEmoji: row.avatar_emoji,
      elderMode: Boolean(row.elder_mode),
    },
    activeFamilyId: row.active_family_id,
    activeRole: row.role,
  };
}

export function requireAuth(req: FastifyRequest, reply: FastifyReply): AuthContext | null {
  const ctx = getAuthFromRequest(req);
  if (!ctx) {
    reply.code(401).send({ error: '未登录或登录已过期，请重新登录' });
    return null;
  }
  return ctx;
}

export function getUserFamilies(userId: string): FamilySummary[] {
  const rows = db
    .prepare(
      `SELECT f.id, f.name, f.invite_code, f.deepseek_api_key_enc, f.deepseek_base_url,
              f.default_model, f.monthly_token_budget, fm.role,
              (SELECT COUNT(*) FROM family_members m WHERE m.family_id = f.id) as member_count
       FROM family_members fm
       JOIN families f ON f.id = fm.family_id
       WHERE fm.user_id = ?
       ORDER BY fm.joined_at ASC`
    )
    .all(userId) as Array<{
    id: string;
    name: string;
    invite_code: string;
    deepseek_api_key_enc: string;
    deepseek_base_url: string;
    default_model: string;
    monthly_token_budget: number;
    role: 'owner' | 'member';
    member_count: number;
  }>;

  return rows.map((r) => {
    const rawKey = CONFIG.localOnly ? '' : decryptSecret(r.deepseek_api_key_enc);
    return {
      id: r.id,
      name: r.name,
      inviteCode: r.role === 'owner' ? r.invite_code : '',
      role: r.role,
      defaultModel: r.default_model === 'deepseek-chat' ? 'deepseek-flash' :
        r.default_model === 'deepseek-reasoner' ? 'deepseek-v4-pro' : r.default_model,
      hasApiKey: Boolean(rawKey),
      maskedApiKey: r.role === 'owner' ? maskApiKey(rawKey) : '',
      deepseekBaseUrl: r.deepseek_base_url,
      monthlyTokenBudget: r.monthly_token_budget,
      memberCount: r.member_count,
    };
  });
}
