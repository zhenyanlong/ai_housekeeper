import { common } from '@kit.AbilityKit';
import { reminderAgentManager } from '@kit.BackgroundTasksKit';
import { notificationManager } from '@kit.NotificationKit';
import { preferences } from '@kit.ArkData';

interface Payload {
  id: string;
  title: string;
  body: string;
  triggerAtIso: string;
}

interface Reply {
  ok: boolean;
  nativeId?: string;
}

interface ThemePreference {
  theme: string;
}

interface PlatformInfo {
  platform: string;
  shellVersion: string;
  webBundleVersion: string;
  supportsNativeReminder: boolean;
  supportsOtaHotUpdate: boolean;
}

const OK: string = '{"ok":true}';
const FAILED: string = '{"ok":false}';

// ArkWeb exposes these through methodList. Its asyncMethodList drops return values.
export class HousekeeperBridge {
  private context: common.UIAbilityContext;
  private store: preferences.Preferences;
  private configuration: preferences.Preferences;
  private pending: Promise<string> = Promise.resolve(OK);
  private editServer: () => void;
  private themeChanged: (theme: string) => void;

  constructor(context: common.UIAbilityContext, editServer: () => void, themeChanged: (theme: string) => void) {
    this.context = context;
    this.editServer = editServer;
    this.themeChanged = themeChanged;
    this.store = preferences.getPreferencesSync(context, { name: 'native_reminders' });
    this.configuration = preferences.getPreferencesSync(context, { name: 'configuration' });
  }

  getTheme(): string {
    const stored = this.configuration.getSync('theme', '');
    const result: ThemePreference = { theme: stored === 'green' || stored === 'blue' ? stored as string : '' };
    return JSON.stringify(result);
  }

  async setTheme(theme: string): Promise<string> {
    if (theme !== 'green' && theme !== 'blue') return FAILED;
    try {
      this.configuration.putSync('theme', theme);
      this.themeChanged(theme);
      await this.configuration.flush();
      return OK;
    } catch {
      return FAILED;
    }
  }

  changeServer(): string {
    // Only the native editor can supply or confirm the new origin.
    setTimeout(() => { this.editServer(); }, 0);
    return OK;
  }

  private serialize(task: () => Promise<string>): Promise<string> {
    this.pending = this.pending.then(task).catch((): string => FAILED);
    return this.pending;
  }

  getPlatformInfo(): string {
    const result: PlatformInfo = {
      platform: 'harmonyos',
      shellVersion: '0.3.3',
      webBundleVersion: '0.3.3',
      supportsNativeReminder: notificationManager.isNotificationEnabledSync(),
      supportsOtaHotUpdate: true
    };
    return JSON.stringify(result);
  }

  async requestPermission(): Promise<boolean> {
    try {
      if (!notificationManager.isNotificationEnabledSync()) {
        await notificationManager.requestEnableNotification(this.context);
      }
      return notificationManager.isNotificationEnabledSync();
    } catch {
      return false;
    }
  }

  private notificationTitle(title: string): string {
    return title.trim() ? title.slice(0, 100) : this.context.resourceManager.getStringSync($r('app.string.app_name').id);
  }

  showNotification(title: string, body: string): Promise<string> {
    return this.serialize(async (): Promise<string> => {
      if (!await this.requestPermission()) return FAILED;
      const request: notificationManager.NotificationRequest = {
        id: 1,
        content: {
          notificationContentType: notificationManager.ContentType.NOTIFICATION_CONTENT_BASIC_TEXT,
          normal: { title: this.notificationTitle(title), text: body.slice(0, 500) }
        }
      };
      await notificationManager.publish(request);
      return OK;
    });
  }

  private async remove(id: string): Promise<void> {
    const nativeId = this.store.getSync(id, -1) as number;
    if (nativeId < 0) return;
    const valid = await reminderAgentManager.getAllValidReminders();
    if (valid.some((entry: reminderAgentManager.ReminderInfo) => entry.reminderId === nativeId)) {
      await reminderAgentManager.cancelReminder(nativeId);
    }
    this.store.deleteSync(id);
    await this.store.flush();
  }

  scheduleLocalReminder(payloadJson: string): Promise<string> {
    return this.serialize(async (): Promise<string> => {
      if (payloadJson.length > 8192) return FAILED;
      const data = JSON.parse(payloadJson) as Payload;
      if (!/^[a-zA-Z0-9_-]{1,100}$/.test(data.id)) return FAILED;
      const at = new Date(data.triggerAtIso);
      if (!Number.isFinite(at.getTime()) || at.getTime() <= Date.now()) return FAILED;
      if (!await this.requestPermission()) return FAILED;
      const reminder: reminderAgentManager.ReminderRequestCalendar = {
        reminderType: reminderAgentManager.ReminderType.REMINDER_TYPE_CALENDAR,
        dateTime: {
          year: at.getFullYear(),
          month: at.getMonth() + 1,
          day: at.getDate(),
          hour: at.getHours(),
          minute: at.getMinutes(),
          second: at.getSeconds()
        },
        title: this.notificationTitle(data.title),
        content: data.body.slice(0, 500),
        wantAgent: { bundleName: 'com.aihousekeeper.harmony', abilityName: 'EntryAbility' }
      };
      await this.remove(data.id);
      const nativeId = await reminderAgentManager.publishReminder(reminder);
      try {
        this.store.putSync(data.id, nativeId);
        await this.store.flush();
      } catch {
        await reminderAgentManager.cancelReminder(nativeId);
        return FAILED;
      }
      const reply: Reply = { ok: true, nativeId: String(nativeId) };
      return JSON.stringify(reply);
    });
  }

  cancelLocalReminder(id: string): Promise<string> {
    return this.serialize(async (): Promise<string> => {
      if (!/^[a-zA-Z0-9_-]{1,100}$/.test(id)) return FAILED;
      await this.remove(id);
      return OK;
    });
  }

  clearReminders(): Promise<string> {
    return this.serialize(async (): Promise<string> => {
      if (Object.keys(this.store.getAllSync()).length > 0) {
        await reminderAgentManager.cancelAllReminders();
        this.store.clearSync();
        await this.store.flush();
      }
      if (notificationManager.isNotificationEnabledSync()) await notificationManager.cancelAll();
      return OK;
    });
  }
}
