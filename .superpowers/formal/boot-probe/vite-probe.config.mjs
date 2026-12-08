import projectConfig from '../../../vite.config.ts';
import { defineConfig, mergeConfig } from 'vite';
import { fileURLToPath } from 'node:url';
export default defineConfig(async (env) => mergeConfig(
  await (typeof projectConfig === 'function' ? projectConfig(env) : projectConfig),
  {
    cacheDir: fileURLToPath(new URL('./vite-cache', import.meta.url)),
    server: { host: '127.0.0.1', port: 5173, strictPort: true,
      watch: { ignored: ['**/.superpowers/formal/boot-probe/**'] } }
  }
));
