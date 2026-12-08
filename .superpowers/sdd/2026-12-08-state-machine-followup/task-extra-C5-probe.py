import argparse
import hashlib
import json
from pathlib import Path
import traceback
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright

ORIGIN = "http://127.0.0.1:5181"
HARNESS = ORIGIN + "/.superpowers/sdd/2026-12-08-state-machine-followup/browser-harness.html"
RAW = ".superpowers/sdd/2026-12-08-state-machine-followup/task-extra-C5-raw.json"

BOOTSTRAP = r"""
(async (used) => {
  const [ReactModule, DOMModule, productsModule, appShellModule, kitModule, dbModule, liveModule] = await Promise.all([
    import('/node_modules/.vite/deps/react.js'),
    import('/node_modules/.vite/deps/react-dom_client.js'),
    import('/src/ui/pages/ProductsPage.tsx'),
    import('/src/ui/AppShell.tsx'),
    import('/src/ui/kit.tsx'),
    import('/src/db/db.ts'),
    import('/node_modules/.vite/deps/dexie-react-hooks.js'),
  ]);
  const React = ReactModule.default || ReactModule;
  const DOM = DOMModule.default || DOMModule;
  const useLiveQuery = liveModule.useLiveQuery || liveModule.default?.useLiveQuery;
  const ProductsPage = productsModule.default;
  const useToast = appShellModule.useToast;
  const Toast = kitModule.Toast;
  const db = dbModule.db;
  window.__c5db = db;
  await db.open();
  await db.products.put({
    id: 'task-extra-C5-A', name: 'C5 原始商品', category: '炮', unitBase: '挂', boxQty: 10,
    priceList: 100, negotiable: true, archived: false, sortOrder: 1,
    createdAt: '2026-12-08T00:00:00.000Z', updatedAt: '2026-12-08T00:00:00.000Z',
  });
  if (used) await db.batches.put({
    id: 'task-extra-C5-used', productId: 'task-extra-C5-A', qtyBase: 1, unitCostFen: 100,
    receivedAt: '2026-12-08', deviceId: 'task-extra-C5-fixture',
    createdAt: '2026-12-08T00:00:00.000Z', updatedAt: '2026-12-08T00:00:00.000Z',
  });
  window.__c5ToastEvents = [];
  window.__c5Writes = [];
  window.__c5Reads = [];
  window.__c5Phase = 'mount';
  const originalPut = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (...args) {
    const value = args[0];
    window.__c5Writes.push({ phase: window.__c5Phase, store: this.name, method: 'put',
      id: value.id || value.key || null, name: value.name || null,
      archived: value.archived ?? null, op: value.op || null, mode: this.transaction.mode,
    });
    return originalPut.apply(this, args);
  };
  const originalDelete = IDBObjectStore.prototype.delete;
  IDBObjectStore.prototype.delete = function (...args) {
    window.__c5Writes.push({ phase: window.__c5Phase, store: this.name, method: 'delete',
      id: args[0], mode: this.transaction.mode });
    return originalDelete.apply(this, args);
  };
  const originalGet = IDBObjectStore.prototype.get;
  IDBObjectStore.prototype.get = function (...args) {
    const request = originalGet.apply(this, args);
    if (this.name === 'products') request.addEventListener('success', () => {
      window.__c5Reads.push({ phase: window.__c5Phase, store: this.name, key: args[0],
        name: request.result?.name ?? null, archived: request.result?.archived ?? null });
    });
    return request;
  };
  function Fixture() {
    const products = useLiveQuery(() => db.products.toArray(), [], []);
    const toastApi = useToast();
    React.useEffect(() => {
      if (toastApi.toast) window.__c5ToastEvents.push({ phase:window.__c5Phase, message:toastApi.toast.msg, tone:toastApi.toast.tone });
    }, [toastApi.toast]);
    return React.createElement(React.Fragment, null,
      React.createElement(ProductsPage, {
        products, inv: new Map(),
        onDone: toastApi.showToast,
        // Management edit/archive/delete scenarios never enter the product-create return path.
      }),
      toastApi.toast ? React.createElement(Toast, {
        message:toastApi.toast.msg, tone:toastApi.toast.tone,
        action:toastApi.toast.action?.label,
        onAction:toastApi.toast.action?.onClick,
        onClose:toastApi.clearToast,
        onPause:toastApi.pauseToast, onResume:toastApi.resumeToast,
      }) : null,
    );
  }
  window.__c5Root = DOM.createRoot(document.querySelector('#fixture'));
  window.__c5Root.render(React.createElement(Fixture));
  window.__c5Ready = true;
})(__USED__);
"""

LOCK = r"""
async (stores) => {
  await new Promise((resolve, reject) => {
    const req = indexedDB.open('yanhuo-erp');
    let done = false;
    const settle = (error) => { if (done) return; done = true; error ? reject(error) : resolve(); };
    req.onblocked = () => settle(new Error('fixture open blocked'));
    req.onerror = () => settle(req.error);
    req.onsuccess = () => {
      const nativeDb = req.result;
      if (done) { nativeDb.close(); return; }
      const tx = nativeDb.transaction(stores, 'readwrite');
      const state = { release:false, requests:0, stores, settled:false, error:null };
      window.__c5Lock = state;
      state.done = new Promise((resolveDone) => {
        tx.oncomplete = () => { state.settled=true; nativeDb.close(); resolveDone({status:'complete', requests:state.requests, stores}); };
        tx.onerror = tx.onabort = () => {
          state.settled=true; state.error=tx.error?.message || 'abort/error'; nativeDb.close();
          settle(new Error(state.error)); resolveDone({status:'abort/error', requests:state.requests, stores, error:state.error});
        };
      });
      state.abort = () => tx.abort();
      const tick = () => {
        if (state.release) return;
        const req = tx.objectStore(stores[0]).get('__task-extra-C5-native-lock__');
        req.onsuccess = () => { state.requests++; settle(); tick(); };
        req.onerror = () => settle(req.error);
      };
      tick();
    };
  });
  return {stores:window.__c5Lock.stores, requests:window.__c5Lock.requests, settled:window.__c5Lock.settled};
}
"""


def only_origin(route):
    parsed = urlsplit(route.request.url)
    if (parsed.scheme, parsed.hostname, parsed.port) == ("http", "127.0.0.1", 5181):
        route.continue_()
    else:
        route.abort()


def phase(page, value):
    page.evaluate("v => { window.__c5Phase = v; }", value)


def snapshot(page):
    return page.evaluate("""() => ({
      dialogs: [...document.querySelectorAll('[role=dialog]')].map(el => ({
        title: el.querySelector('h2')?.textContent,
        name: el.querySelector('input[placeholder="比如：大地红 1000 响"]')?.value ?? null,
        buttons: [...el.querySelectorAll('button')].map(b => ({text:b.getAttribute('aria-label') || b.textContent.trim(), disabled:b.disabled})),
        alerts: [...el.querySelectorAll('[role=alert]')].map(x=>x.textContent),
      })),
      listNames: [...document.querySelectorAll('.glass-list__title')].map(el => el.textContent),
      production_toasts: window.__c5ToastEvents.slice(),
      currentToast: document.querySelector('.glass-toast__text')?.textContent ?? null,
      nativeWrites: window.__c5Writes.slice(),
      productReads: window.__c5Reads.slice(),
      lock: window.__c5Lock ? {requests:window.__c5Lock.requests, stores:window.__c5Lock.stores, settled:window.__c5Lock.settled} : null,
    })""")


def persisted(page):
    return page.evaluate("""async () => ({
      products: await window.__c5db.products.toArray(),
      outbox: await window.__c5db.outbox.toArray(),
      batches: await window.__c5db.batches.toArray(),
    })""")


def release(page):
    return page.evaluate("""async () => {
      const state = window.__c5Lock;
      if (!state) return null;
      state.release = true;
      return await state.done;
    }""")


def create_fixture(browser, used=False):
    context = browser.new_context(viewport={"width": 1280, "height": 900}, service_workers="block")
    page = context.new_page()
    page.set_default_timeout(10000)
    page.add_init_script("localStorage.setItem('yh-sync-disabled','1')")
    page.route("**/*", only_origin)
    page.goto(HARNESS, wait_until="networkidle")
    page.wait_for_function("window.fixtureReady === true")
    page.evaluate(BOOTSTRAP.replace("__USED__", "true" if used else "false"))
    page.wait_for_function("window.__c5Ready === true && document.querySelector('.glass-list__title')")
    return context, page


def open_product(page):
    page.locator('.glass-list__item').first.click()
    modal = page.get_by_role('dialog', name='编辑商品', exact=True)
    modal.wait_for()
    return modal


def set_name(modal, text):
    modal.get_by_label('商品名', exact=True).fill(text)


def wait_reads(page, count):
    page.wait_for_function("n => window.__c5Reads.length >= n", arg=count)


def close_fixture(context, page):
    try:
        page.evaluate("""() => {
          if (window.__c5Lock && !window.__c5Lock.settled) window.__c5Lock.release = true;
          window.__c5Root?.unmount();
          window.__c5db?.close();
        }""")
    finally:
        context.close()


def save_dismiss_reopen(browser, stores):
    context, page = create_fixture(browser)
    result = {"scenario": "save-A-dismiss-open-new-B-release", "lock_stores": stores}
    try:
        modal = open_product(page)
        set_name(modal, 'C5 已提交A')
        phase(page, 'hold-native-transaction')
        result['lock_acquired'] = page.evaluate(LOCK, stores)
        phase(page, 'save-A-pending')
        modal.get_by_role('button', name='保存', exact=True).click()
        modal.get_by_role('button', name='保存中…', exact=True).wait_for()
        if stores == ['syncMeta']:
            wait_reads(page, 1)
        result['while_pending'] = snapshot(page)
        phase(page, 'dismiss-A')
        modal.get_by_role('button', name='关闭', exact=True).click()
        modal.wait_for(state='detached')
        phase(page, 'open-new-B')
        page.get_by_role('button', name='新建', exact=True).click()
        new_modal = page.get_by_role('dialog', name='新建商品', exact=True)
        set_name(new_modal, 'C5 尚未保存B')
        new_modal.get_by_label('零售标价（元 / 个）', exact=True).fill('2.00')
        result['new_B_before_release'] = snapshot(page)
        phase(page, 'attempt-B-save-while-A-pending')
        new_modal.get_by_role('button', name='保存', exact=True).click()
        page.wait_for_timeout(100)
        result['new_B_after_save_attempt'] = snapshot(page)
        phase(page, 'release-A')
        result['native_lock_result'] = release(page)
        page.wait_for_function("window.__c5ToastEvents.some(x=>x.message==='已保存')")
        page.wait_for_timeout(150)
        result['after_release'] = snapshot(page)
        result['persisted'] = persisted(page)
        result['observable_red'] = len(result['new_B_before_release']['dialogs']) == 1 and len(result['after_release']['dialogs']) == 0
        result['red_predicate'] = 'Completing dismissed save A must not close the newer B form and lose its in-memory accepted text.'
        return result
    finally:
        close_fixture(context, page)


def save_delete(browser, used):
    context, page = create_fixture(browser, used)
    result = {"scenario":"save-A-then-delete-while-save-pending", "used_product":used, "lock_stores":["syncMeta"]}
    try:
        modal = open_product(page)
        set_name(modal, 'C5 用户已保存的新名字')
        phase(page, 'hold-native-transaction')
        result['lock_acquired'] = page.evaluate(LOCK, ['syncMeta'])
        phase(page, 'save-edited-name')
        modal.get_by_role('button', name='保存', exact=True).click()
        modal.get_by_role('button', name='保存中…', exact=True).wait_for()
        wait_reads(page, 1)
        result['save_pending'] = snapshot(page)
        phase(page, 'open-delete-while-saving')
        modal.get_by_role('button', name='删除', exact=True).click()
        confirm = page.get_by_role('dialog', name='删除「C5 原始商品」？', exact=True)
        confirm.get_by_role('button', name='删除', exact=True).click()
        confirm.get_by_role('button', name='处理中…', exact=True).wait_for()
        if used:
            wait_reads(page, 2)
        result['both_pending'] = snapshot(page)
        phase(page, 'release-both')
        result['native_lock_result'] = release(page)
        page.wait_for_function("window.__c5ToastEvents.some(x=>x.message==='已处理')")
        result['persisted'] = persisted(page)
        result['after_release'] = snapshot(page)
        products = result['persisted']['products']
        result['observable_red'] = used and len(products) == 1 and products[0]['name'] != 'C5 用户已保存的新名字'
        result['red_predicate'] = 'Deleting a used product should archive it while retaining the successful preceding name edit.'
        return result
    finally:
        close_fixture(context, page)


def archive_dismiss_reopen_save(browser):
    context, page = create_fixture(browser)
    result = {"scenario":"archive-A-pending-dismiss-reopen-save-B", "lock_stores":["syncMeta"]}
    try:
        modal = open_product(page)
        result['lock_acquired'] = page.evaluate(LOCK, ['syncMeta'])
        phase(page, 'archive-A-pending')
        modal.get_by_role('button', name='停用', exact=True).click()
        page.wait_for_function("document.querySelector('.glass-sheet__actions button.glass-btn--secondary')?.disabled === true")
        wait_reads(page, 1)
        result['archive_pending'] = snapshot(page)
        modal.get_by_role('button', name='关闭', exact=True).click()
        modal.wait_for(state='detached')
        phase(page, 'reopen-same-product-B')
        modal = open_product(page)
        set_name(modal, 'C5 B第二次改名')
        result['B_before_save'] = snapshot(page)
        phase(page, 'save-B-while-page-saving')
        modal.get_by_role('button', name='保存', exact=True).click()
        page.wait_for_timeout(100)
        result['B_after_save_before_release'] = snapshot(page)
        phase(page, 'release-archive-A')
        result['native_lock_result'] = release(page)
        page.wait_for_function("window.__c5ToastEvents.some(x=>x.message==='已停用')")
        result['persisted'] = persisted(page)
        result['after_release'] = snapshot(page)
        result['observable_red'] = result['persisted']['products'][0]['name'] != 'C5 B第二次改名' and len(result['after_release']['dialogs']) == 0
        result['red_predicate'] = 'A newer reopened form should not expose a silent no-op save and then be closed by an older archive completion.'
        return result
    finally:
        close_fixture(context, page)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--assert-no-red', action='store_true', help='Run the real fixture and fail if any observed C5 error persists.')
    args = parser.parse_args()
    source_files = ['src/ui/pages/ProductsPage.tsx', 'src/ui/kit.tsx', 'src/ui/AppShell.tsx', 'src/db/repo.ts', 'src/db/db.ts', 'src/db/outbox.ts', 'src/db/syncControl.ts']
    report = {
        'source_sha256':{name:hashlib.sha256(Path(name).read_bytes()).hexdigest() for name in source_files},
        'probe_sha256':hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
        'probe':'extra/C5 actual ProductsPage and ProductFormModal with native IndexedDB transaction locks',
        'origin':ORIGIN,
        'safety':{'sync_disabled_before_bootstrap':True,'service_workers':'block','exact_origin_only':True,'context':'fresh nonpersistent per scenario','actual_app_bootstrap':False},
        'production_paths':{'ProductsPage':'actual production module','ProductFormModal':'actual production component','repository':'actual imported production Dexie repo functions','onSave':'actual ProductsPage.save callback','onDone':'actual AppShell.useToast + kit.Toast callback and renderer','AppShell_route_shell':'not mounted; ProductsPage is rendered directly in isolated fixture','onCreated':'not part of tested edit/archive/delete flows'},
        'mocked_repository_or_page_callback':False,
        'results':[],
        'harness_errors':[],
    }
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        try:
            for label, run in [
                ('minimal-save-dismiss-reopen-outbox-lock', lambda: save_dismiss_reopen(browser, ['outbox'])),
                ('save-dismiss-reopen-syncmeta-lock', lambda: save_dismiss_reopen(browser, ['syncMeta'])),
                ('save-delete-used', lambda: save_delete(browser, True)),
                ('save-delete-unused-control', lambda: save_delete(browser, False)),
                ('archive-dismiss-reopen-save', lambda: archive_dismiss_reopen_save(browser)),
            ]:
                try:
                    result = run()
                    result['label'] = label
                    report['results'].append(result)
                    print(label + ': observable_red=' + str(result['observable_red']), flush=True)
                except Exception:
                    report['harness_errors'].append({'label':label,'error':traceback.format_exc()})
                    print(label + ': HARNESS ERROR\n' + traceback.format_exc(), flush=True)
        finally:
            browser.close()
    with open(RAW, 'w', encoding='utf-8') as f:
        json.dump(report, f, ensure_ascii=False, indent=2)
        f.write('\n')
    print(json.dumps(report, ensure_ascii=False, indent=2))
    if report['harness_errors']:
        raise SystemExit(2)
    if args.assert_no_red:
        failed = [r['label'] for r in report['results'] if r['observable_red']]
        assert not failed, 'C5 actual production path RED: ' + ', '.join(failed)


if __name__ == '__main__':
    main()
