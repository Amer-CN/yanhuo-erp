export type ThemePreference = 'system' | 'light' | 'dark';
export type Theme = Exclude<ThemePreference, 'system'>;

export const SYSTEM_THEME_QUERY = '(prefers-color-scheme: dark)';
export const DARK_BACKGROUND = '#111312';
export const LIGHT_BACKGROUND = '#f4f3f0';

export function initialThemePreference(saved: string | null): ThemePreference {
  return saved === 'light' || saved === 'dark' || saved === 'system' ? saved : 'system';
}

export function resolveTheme(preference: ThemePreference, systemTheme: Theme): Theme {
  return preference === 'system' ? systemTheme : preference;
}
