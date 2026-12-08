"""Native Chromium G6 review probe for stale conflict UI refresh.

Uses a non-persistent browser context and the existing local Vite harness at
127.0.0.1:5181. All sync is disabled; global fetch is replaced with a rejecting
counter and browser requests outside the harness origin are blocked. This file
prints JSON only and does not write probe output or modify project/source files.
"""
import json
import os
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright

BASE = os.environ.get("G6_REVIEW_BASE", "http://127.0.0.1:5181")
ORIGIN = ("http", "127.0.0.1", 5181)
HARNESS = "/.superpowers/sdd/2026-12-08-state-machine-followup/browser-harness.html"
INIT = r"""(() => {
  localStorage.setItem('yh-sync-disabled', '1');
  window.__g6ReviewFetchCalls = [];
  window.fetch = async (input) => {
    window.__g6ReviewFetchCalls.push(String(input));
    throw new Error('G6 review probe forbids fetch');
  };
})()"""

SETUP = r"""async () => {
  const React = (await import('/node_modules/.vite/deps/react.js')).default;
  const Client = (await import('/node_modules/.vite/deps/react-dom_client.js')).default;
  const Dom = (await import('/node_modules/.vite/deps/react-dom.js')).default;
  const SettingsPage = (await import('/src/ui/pages/SettingsPage.tsx')).default;
  const { AppUpdateProvider } = await import('/src/ui/useAppUpdate.tsx');
  const { db } = await import('/src/db/db.ts');
  const { loadConflicts } = await import('/src/db/sync.ts');
  await db.open();

  const suffix = crypto.randomUUID();
  const currentId = `g6-review-current-${suffix}`;
  const unknownId = `g6-review-unknown-${suffix}`;
  const missingSettingId = `g6-review-missing-setting-${suffix}`;
  const missingValueSettingId = `g6-review-missing-value-setting-${suffix}`;
  await db.transaction('rw', [db.products, db.settings, db.conflicts], async () => {
    await db.products.clear();
    await db.settings.clear();
    await db.conflicts.clear();
    const product = { id: currentId, name: '本机基线商品', unitBase: '个', priceList: 1000 };
    await db.products.put(product);
    await db.conflicts.bulkAdd([
      {
        at: '2026-12-08T09:01:00.000Z', kind: 'product', recordId: currentId,
        local: JSON.stringify(product),
        remote: JSON.stringify({ ...product, name: '冲突云端商品', priceList: 1200 })
      },
      {
        at: '2026-12-08T09:02:00.000Z', kind: 'future-kind', recordId: unknownId,
        local: JSON.stringify({ id: unknownId, value: 'old' }),
        remote: JSON.stringify({ id: unknownId, value: 'remote' })
      },
      {
        at: '2026-12-08T09:03:00.000Z', kind: 'setting', recordId: missingSettingId,
        local: JSON.stringify({ key: missingSettingId, value: 'before' }),
        remote: JSON.stringify({ key: missingSettingId, value: 'after' })
      },
      {
        at: '2026-12-08T09:04:00.000Z', kind: 'setting', recordId: missingValueSettingId,
        local: JSON.stringify({ key: missingValueSettingId }),
        remote: JSON.stringify({ key: missingValueSettingId, value: 'after' })
      }
    ]);
  });

  window.__g6ReviewToasts = [];
  const sync = {
    configured: false, online: true, syncing: false, pending: 0, lastSyncAt: null, error: null,
    syncNow: async () => {}, remoteChanges: [], clearRemoteChanges: () => {},
    initialSync: 'done', pulledCount: 0, deferredLines: 0, hasMore: false
  };
  function Fixture() {
    return React.createElement(AppUpdateProvider, null,
      React.createElement(SettingsPage, {
        settings: {}, deviceId: 'g6-review-device', sync, theme: 'dark',
        onToggleTheme: () => {}, onDone: (...args) => window.__g6ReviewToasts.push(args)
      })
    );
  }
  window.__g6ReviewRoot = Client.createRoot(document.getElementById('fixture'));
  Dom.flushSync(() => window.__g6ReviewRoot.render(React.createElement(Fixture)));
  return {
    ids: { currentId, unknownId, missingSettingId, missingValueSettingId },
    views: await loadConflicts(),
    syncDisabled: localStorage.getItem('yh-sync-disabled')
  };
}"""

MUTATE_CURRENT = r"""async (currentId) => {
  const { db } = await import('/src/db/db.ts');
  const { loadConflicts } = await import('/src/db/sync.ts');
  await db.products.update(currentId, { name: '更新后商品', priceList: 1500 });
  return { views: await loadConflicts(), current: await db.products.get(currentId) };
}"""

BUTTON_STATES = r"""(ids) => Array.from(document.querySelectorAll('button'))
  .filter((button) => button.textContent?.trim() === '用云端')
  .map((button) => ({
    disabled: button.disabled,
    cardText: button.closest('.glass-status')?.innerText ?? '',
    matches: Object.entries(ids).filter(([, id]) =>
      id && button.closest('.glass-status')?.innerText.includes(id)
    ).map(([name]) => name),
    disabledReason: button.closest('.glass-status')?.querySelector('[role="status"]')?.textContent ?? null
  }))"""


def run():
    blocked_requests = []
    console_errors = []
    page_errors = []
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True)
        context = browser.new_context(service_workers="block", viewport={"width": 1280, "height": 1800})
        try:
            page = context.new_page()
            page.on("console", lambda message: console_errors.append(message.text) if message.type == "error" else None)
            page.on("pageerror", lambda error: page_errors.append(str(error)))

            def route_guard(route):
                url = urlsplit(route.request.url)
                if (url.scheme, url.hostname, url.port) == ORIGIN and url.username is None and url.password is None:
                    route.continue_()
                else:
                    blocked_requests.append(route.request.url)
                    route.abort()

            page.route("**/*", route_guard)
            page.add_init_script(INIT)
            page.goto(BASE + HARNESS, wait_until="domcontentloaded")
            page.wait_for_function("window.fixtureReady === true")
            seeded = page.evaluate(SETUP)

            page.get_by_role("button", name="查看", exact=True).evaluate("element => element.click()")
            page.get_by_role("button", name="用云端", exact=True).first.wait_for(timeout=10000)
            initial_buttons = page.evaluate(BUTTON_STATES, seeded["ids"])

            mutation = page.evaluate(MUTATE_CURRENT, seeded["ids"]["currentId"])
            try:
                page.wait_for_function(
                    """(id) => Array.from(document.querySelectorAll('button')).some((button) =>
                      button.textContent?.trim() === '用云端' && button.disabled &&
                      button.closest('.glass-status')?.innerText.includes(id)
                    )""",
                    arg=seeded["ids"]["currentId"],
                    timeout=3000,
                    polling="raf"
                )
                observed_disabled_transition = True
            except Exception:
                observed_disabled_transition = False
            after_mutation_buttons = page.evaluate(BUTTON_STATES, seeded["ids"])
            fetch_calls = page.evaluate("window.__g6ReviewFetchCalls")

            expected_current_disabled = any(
                "currentId" in button["matches"] and button["disabled"] and button["disabledReason"]
                for button in after_mutation_buttons
            )
            expected_unknown_disabled = any(
                "unknownId" in button["matches"] and button["disabled"]
                for button in initial_buttons
            )
            expected_missing_setting_disabled = any(
                "missingSettingId" in button["matches"] and button["disabled"]
                for button in initial_buttons
            )
            expected_missing_value_setting_disabled = any(
                "missingValueSettingId" in button["matches"] and button["disabled"]
                for button in initial_buttons
            )
            return {
                "probe": "task-sync-G6-review-native",
                "browser": "Chromium non-persistent context",
                "allowedOrigin": BASE,
                "actualComponent": "SettingsPage + AppUpdateProvider + real Sheet and conflict rows",
                "scenario": "open eligible conflict, update the current product row through Dexie, then observe the mounted UI without clicking adoption",
                "seededViews": seeded["views"],
                "initialButtons": initial_buttons,
                "afterMutation": mutation,
                "afterMutationButtons": after_mutation_buttons,
                "observedDisabledTransition": observed_disabled_transition,
                "expected": {
                    "currentRowBecomesDisabledWithReason": expected_current_disabled,
                    "unknownKindRemainsDisabled": expected_unknown_disabled,
                    "missingSettingRemainsDisabled": expected_missing_setting_disabled,
                    "missingSettingWithoutBaselineValueRemainsDisabled": expected_missing_value_setting_disabled
                },
                "passed": all([
                    expected_current_disabled,
                    expected_unknown_disabled,
                    expected_missing_setting_disabled,
                    expected_missing_value_setting_disabled
                ]),
                "fetchCalls": fetch_calls,
                "blockedExternalRequests": blocked_requests,
                "browserConsoleErrors": console_errors,
                "pageErrors": page_errors,
                "syncDisabled": seeded["syncDisabled"]
            }
        finally:
            context.close()
            browser.close()


if __name__ == "__main__":
    print(json.dumps(run(), ensure_ascii=False, indent=2))
