export const APP_NAME = '鲸鱼娘管家';
export const WEB_BUNDLE_VERSION = '0.3.3';

export type MemberRole = 'owner' | 'member';
export type ConversationScope = 'family' | 'private';
export type RepeatRule = 'none' | 'daily' | 'weekly' | 'monthly' | 'custom_days';
export type ScheduleStatus = 'pending' | 'done';

export interface UserProfile {
  id: string;
  username: string;
  displayName: string;
  avatarEmoji: string;
  elderMode: boolean;
}

export interface FamilySummary {
  id: string;
  name: string;
  inviteCode: string;
  role: MemberRole;
  defaultModel: string;
  hasApiKey: boolean;
  maskedApiKey: string;
  deepseekBaseUrl: string;
  monthlyTokenBudget: number;
  memberCount: number;
}

export interface InventoryItem {
  id: string;
  familyId: string;
  name: string;
  category: string;
  quantity: number;
  unit: string;
  location: string;
  expiresAt: string | null;
  lowStockThreshold: number;
  notes: string;
  updatedBy: string;
  updatedAt: string;
}

export interface ScheduleItem {
  id: string;
  familyId: string;
  title: string;
  description: string;
  dueAt: string;
  repeatRule: RepeatRule;
  repeatInterval: number;
  notifiedAt?: string | null;
  assigneeName: string;
  status: ScheduleStatus;
  createdBy: string;
  createdAt: string;
}

export interface CronTaskItem {
  id: string;
  familyId: string;
  name: string;
  cronExpr: string;
  prompt: string;
  enabled: boolean;
  lastRunAt: string | null;
  lastResult: string | null;
  createdAt: string;
}

export interface MemoryItem {
  id: string;
  familyId: string;
  category: string;
  title: string;
  content: string;
  source: string;
  pinned: boolean;
  updatedAt: string;
}

export interface ConversationItem {
  id: string;
  familyId: string;
  scope: ConversationScope;
  ownerUserId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

export interface ToolActionRecord {
  name: string;
  args: Record<string, unknown>;
  result: string;
}

export interface ChatMessageItem {
  id: string;
  conversationId: string;
  familyId: string;
  role: 'user' | 'assistant' | 'system';
  senderName: string;
  content: string;
  reasoningContent?: string | null;
  toolActions?: ToolActionRecord[];
  createdAt: string;
}

export interface NativeReminderPayload {
  id: string;
  title: string;
  body: string;
  triggerAtIso: string;
}

export interface OtaManifest {
  webBundleVersion: string;
  minShellVersion: string;
  releasedAt: string;
  changelog: string;
  webBundleUrl: string;
  androidApk?: {
    version: string;
    downloadUrl: string;
    notes: string;
  };
  harmonyNext: {
    version: string;
    distributionMode: string;
    agcTestingGuide: string;
  };
  windowsDebug: {
    version: string;
    bridgePort: number;
    command: string;
  };
}

export type ThemeName = 'green' | 'blue';

export interface HousekeeperBridge {
  getTheme(): Promise<{ theme: ThemeName | '' } | null>;
  setTheme(theme: ThemeName): Promise<{ ok: boolean } | null>;
  getPlatformInfo(): Promise<{
    platform: 'windows' | 'android' | 'harmonyos' | 'web';
    shellVersion: string;
    webBundleVersion: string;
    supportsNativeReminder: boolean;
    supportsOtaHotUpdate: boolean;
  }>;
  showNotification(title: string, body: string): Promise<{ ok: boolean }>;
  scheduleLocalReminder(payload: NativeReminderPayload): Promise<{ ok: boolean; nativeId?: string }>;
  cancelLocalReminder(id: string): Promise<{ ok: boolean }>;
  checkOtaUpdate(serverOrigin: string): Promise<{
    hasUpdate: boolean;
    currentVersion: string;
    latestVersion: string;
    changelog: string;
  }>;
  setDebugViewport?(mode: 'mobile' | 'desktop'): Promise<{ ok: boolean }>;
}
