import type { HousekeeperBridge, ThemeName } from '@housekeeper/shared';
import type { Preference } from './preferences.mjs';

export const themes: Record<ThemeName, {
  name: string; colors: string; mark: string; scene: string; manifest: string;
}>;
export function createThemePreference(
  bridge: Pick<HousekeeperBridge, 'getTheme' | 'setTheme'>
): Preference<ThemeName> & { refresh(): Promise<void> };
