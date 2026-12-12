import { useSyncExternalStore } from 'react';
import { nativeBridge } from './api';
import { createThemePreference, themes } from './theme.mjs';

const preference = createThemePreference(nativeBridge);
export const selectTheme = preference.select;

export function useAppearance() {
  const choice = useSyncExternalStore(preference.subscribe, preference.getSnapshot);
  return { ...choice, theme: themes[choice.value] };
}

function applyTheme() {
  const { value } = preference.getSnapshot();
  const root = document.documentElement;
  root.dataset.theme = value;
  const theme = themes[value];
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', getComputedStyle(root).getPropertyValue('--accent').trim());
  document.querySelector('link[rel="icon"]')?.setAttribute('href', theme.mark);
  document.querySelector('link[rel="manifest"]')?.setAttribute('href', theme.manifest);
}

// Apply the local choice before React paints. A pet menu can change it while the app is in the background.
applyTheme();
const unsubscribe = preference.subscribe(applyTheme);
void preference.refresh();
window.addEventListener('focus', preference.refresh);
if (import.meta.hot) import.meta.hot.dispose(() => {
  unsubscribe();
  window.removeEventListener('focus', preference.refresh);
});
