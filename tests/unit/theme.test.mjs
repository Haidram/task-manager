import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

const theme = readFileSync('src/styles/site-theme.css', 'utf8');
test('each theme provides the essential UI colors', () => {
  for (const role of ['surface', 'panel', 'secondary', 'divider', 'ring']) {
    expect(theme).toContain(`--${role}: light-dark(`);
  }
  for (const scheme of ['light', 'dark']) {
    expect(theme).toContain(`--ink: var(--ink-${scheme});`);
  }
});
test('text and background contrast meets WCAG AA in both themes', () => {
  function hexColors(role, count) {
    const line = theme.split('\n').find((row) => row.trim().startsWith(`--${role}:`));
    const colors = line?.match(/#[0-9a-f]{6}/gi) ?? [];
    expect(colors, `--${role}`).toHaveLength(count);
    return colors;
  }
  function luminances(role) {
    const colors = role === 'ink'
      ? [...hexColors('ink-light', 1), ...hexColors('ink-dark', 1)]
      : hexColors(role, 2);
    return colors.map((color) => {
      const [r, g, b] = [1, 3, 5].map((i) => {
        const c = Number.parseInt(color.slice(i, i + 2), 16) / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    });
  }
  for (const role of ['ink', 'secondary']) {
    const fg = luminances(role);
    for (const bg of ['surface', 'panel']) {
      luminances(bg).forEach((value, i) => {
        expect((Math.max(fg[i], value) + 0.05) / (Math.min(fg[i], value) + 0.05)).toBeGreaterThanOrEqual(4.5);
      });
    }
  }
});
