import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import appConfig from '../../../vite.config';

const oldSettingsPath = '.superpowers/sdd/2026-12-08-state-machine-followup/task-extra-C6-baseline-settings-count.tsx';
const oldSettingsLoader = {
  name: 'c6-read-only-0123ace-settings-source',
  enforce: 'pre' as const,
  load(id: string) {
    if (id.replaceAll('\\', '/').endsWith('/src/ui/pages/SettingsPage.tsx')) {
      return readFileSync(oldSettingsPath, 'utf8');
    }
  }
};

export default defineConfig(async (env) => {
  const base = await appConfig(env);
  return { ...base, plugins: [...(base.plugins ?? []), oldSettingsLoader] };
});
