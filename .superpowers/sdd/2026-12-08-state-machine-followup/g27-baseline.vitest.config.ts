// Read-only baseline replay: load exact audited sync.ts from the preserved worktree.
// This is a test runner artifact; it never rewrites either production checkout.
import { readFileSync } from 'node:fs';
import { defineConfig } from 'vitest/config';
const baselineSource = 'F:/AIXM/烟花爆竹/.agents/worktrees/opening-stock-carryover/src/db/sync.ts';
export default defineConfig({
  plugins: [{
    name: 'g27-exact-audited-source',
    enforce: 'pre',
    load(id) {
      if (id.replaceAll('\\', '/').endsWith('/state-machine-followup/src/db/sync.ts')) {
        return readFileSync(baselineSource, 'utf8');
      }
    }
  }],
  test: { include: ['tests/sync-legacy-parent-tombstone.test.ts'], environment: 'node', setupFiles: ['tests/setup.ts'] }
});
