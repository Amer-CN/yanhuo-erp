import { describe, expect, it } from 'vitest';
import { initialThemePreference, resolveTheme } from '../src/ui/theme';

describe('theme preference', () => {
  it('uses system appearance when the saved preference is missing or invalid', () => {
    expect(initialThemePreference(null)).toBe('system');
    expect(initialThemePreference('sepia')).toBe('system');
  });

  it('keeps explicit light and dark preferences', () => {
    expect(initialThemePreference('light')).toBe('light');
    expect(initialThemePreference('dark')).toBe('dark');
  });

  it('resolves system preference to the current system appearance', () => {
    expect(resolveTheme('system', 'light')).toBe('light');
    expect(resolveTheme('system', 'dark')).toBe('dark');
    expect(resolveTheme('light', 'dark')).toBe('light');
  });
});
