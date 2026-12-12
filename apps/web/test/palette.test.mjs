import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';

const src = new URL('../src/', import.meta.url);
const readCss = name => readFileSync(new URL(name, src), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const shared = {};
const themes = new Map();

// Read both palettes independently so the default theme cannot mask a missing override.
for (const [, selectors, body] of readCss('palette.css').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
  const tokens = Object.fromEntries([...body.matchAll(/--([\w-]+)\s*:\s*([^;]+)/g)]
    .map(([, name, value]) => [name, value.trim()]));
  const selectorsByTheme = [...selectors.matchAll(/\[data-theme\s*=\s*["']?([\w-]+)["']?\]/g)];
  if (!selectorsByTheme.length && selectors.includes(':root')) Object.assign(shared, tokens);
  for (const [, theme] of selectorsByTheme) themes.set(theme, { ...themes.get(theme), ...tokens });
}

test('both themes provide the same tokens and all referenced CSS variables resolve', () => {
  assert.ok(themes.has('green') && themes.has('blue'));
  assert.deepEqual(Object.keys(themes.get('green')).sort(), Object.keys(themes.get('blue')).sort());
  const styles = readdirSync(src, { recursive: true })
    .filter(name => name.endsWith('.css') && name !== 'palette.css')
    .map(name => readCss(name.replaceAll('\\', '/'))).join('\n');
  const local = new Set([...styles.matchAll(/--([\w-]+)\s*:/g)].map(match => match[1]));
  const used = new Set([...styles.matchAll(/var\(\s*--([\w-]+)/g)].map(match => match[1]));
  for (const [theme, tokens] of themes) {
    for (const key of used) {
      assert.ok(local.has(key) || tokens[key] || shared[key], theme + ' is missing --' + key);
    }
  }
});

// WCAG relative luminance of opaque sRGB colors. Compare unrounded ratios.
function luminance(color) {
  assert.match(color, /^#(?:[\da-f]{3}|[\da-f]{6})$/i, 'Expected an opaque palette color: ' + color);
  const hex = color.length === 4 ? color.slice(1).replace(/./g, '$&$&') : color.slice(1);
  const [r, g, b] = hex.match(/../g).map(channel => {
    const c = parseInt(channel, 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

for (const [theme, tokens] of themes) {
  test(theme + ' text, chat bubbles, buttons and essential controls have sufficient contrast', () => {
    const palette = { ...shared, ...tokens };
    const failures = [];
    function check(foreground, backgrounds, minimum = 4.5) {
      const fg = luminance(palette[foreground]);
      for (const background of backgrounds) {
        const bg = luminance(palette[background]);
        const ratio = (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
        if (ratio < minimum) failures.push('--' + foreground + ' on --' + background + ': ' + ratio.toFixed(3) + ' < ' + minimum);
      }
    }
    check('ink', ['paper', 'rail', 'surface', 'tint', 'tint-light']);
    check('muted', ['paper', 'rail', 'surface', 'tint', 'switch-track']);
    check('placeholder', ['surface']);
    check('on-accent', ['accent', 'accent-deep', 'toast']);
    check('accent', ['surface', 'paper', 'rail', 'tint', 'tint-light']);
    check('bubble-copy', ['tint-light']);
    check('portrait-text', ['surface', 'portrait-light', 'portrait-bg', 'portrait-tint']);
    check('avatar-text', ['avatar-bg']);
    check('red', ['surface', 'danger-tint']);
    check('warning', ['warning-tint']);
    check('welcome-title', ['welcome-start', 'welcome-end'], 3);
    check('welcome-text', ['welcome-start', 'welcome-end']);
    for (const text of ['ink', 'hero-text', 'hero-action']) check(text, ['hero-start', 'hero-end', 'hero-base']);
    check('item-text', ['item-bg'], 3); // Inventory icon
    check('focus', ['surface', 'paper', 'rail', 'tint'], 3);
    check('tick-line', ['surface'], 3);
    check('portrait-active', ['portrait-light'], 3);
    assert.deepEqual(failures, []);
  });
}

test('both themes ship their own SVG mark and scenery', () => {
  for (const file of ['mark.svg', 'mark-blue.svg', 'garden.svg', 'coast.svg']) {
    const asset = readFileSync(new URL('../public/' + file, import.meta.url), 'utf8');
    assert.match(asset, /<svg\b[^>]*>\s*<[^>]+>[\s\S]*<\/svg>/i, file);
  }
});
