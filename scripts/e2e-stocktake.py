"""Single-product physical-stock count E2E (loopback only).

Run against this worktree's dev server:
    python scripts/e2e-stocktake.py --base http://127.0.0.1:4182/

Every run creates a fresh browser context, disables sync before app bootstrap,
blocks non-loopback requests, and writes temporary screenshot/ledger evidence.
"""

from __future__ import annotations

import argparse
import ipaddress
import json
import re
import sys
import tempfile
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

sys.stdout.reconfigure(encoding="utf-8", errors="replace", line_buffering=True)
sys.stderr.reconfigure(encoding="utf-8", errors="replace")

PRODUCT = "大地红 1000 响"


def assert_loopback(base: str) -> None:
    parsed = urlsplit(base)
    try:
        loopback = parsed.hostname == "localhost" or ipaddress.ip_address(parsed.hostname or "").is_loopback
    except ValueError:
        loopback = False
    if parsed.scheme not in {"http", "https"} or not loopback or parsed.username or parsed.password:
        raise ValueError(f"only a loopback test URL is allowed: {base}")


def hold_adjustments(page) -> None:
    page.evaluate("""async () => {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open('yanhuo-erp');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => resolve(request.result);
      });
      const tx = db.transaction('adjustments', 'readwrite');
      let hold = true;
      window.__stocktakeReleaseAdjustment = () => { hold = false; };
      window.__stocktakeAdjustmentReleased = false;
      tx.oncomplete = () => { db.close(); window.__stocktakeAdjustmentReleased = true; };
      await new Promise(resolve => {
        let started = false;
        const tick = () => {
          const request = tx.objectStore('adjustments').get('__stocktake_hold__');
          request.onsuccess = () => {
            if (!started) { started = true; resolve(); }
            if (hold) tick();
          };
        };
        tick();
      });
    }""")


def read_ledger(page) -> dict:
    return page.evaluate("""async () => {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open('yanhuo-erp');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => resolve(request.result);
      });
      try {
        const names = ['products', 'batches', 'orders', 'lines', 'adjustments', 'outbox'];
        const tx = db.transaction(names, 'readonly');
        return Object.fromEntries(await Promise.all(names.map(name => new Promise((resolve, reject) => {
          const request = tx.objectStore(name).getAll();
          request.onerror = () => reject(request.error);
          request.onsuccess = () => resolve([name, request.result]);
        }))));
      } finally { db.close(); }
    }""")


def save_evidence(page, out: Path, name: str, extra: dict | None = None) -> dict:
    ledger = read_ledger(page)
    (out / f"{name}.json").write_text(
        json.dumps({"ledger": ledger, **(extra or {})}, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    page.screenshot(path=str(out / f"{name}.png"), full_page=True)
    return ledger


def open_stock(page) -> None:
    page.get_by_role("button", name="库存", exact=True).click()
    expect(page.get_by_text("库存总件数", exact=True)).to_be_visible()


def open_product(page) -> None:
    page.locator(".stock-page li").filter(has_text=PRODUCT).click()
    expect(page.get_by_role("dialog", name=PRODUCT, exact=True)).to_be_visible()


def fill_count(page, boxes: str, loose: str) -> None:
    dialog = page.get_by_role("dialog", name=PRODUCT, exact=True)
    dialog.get_by_label("整箱（箱）", exact=True).fill(boxes)
    dialog.get_by_label("散件（挂）", exact=True).fill(loose)


def count_adjustments(ledger: dict) -> int:
    return sum(1 for row in ledger["adjustments"] if row["productId"] == "sample-1")


def count_adjustment_outbox(ledger: dict) -> int:
    return sum(1 for row in ledger["outbox"] if row["kind"] == "adjustment")


def bump_recovery_generation(page) -> None:
    page.evaluate("""async () => {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open('yanhuo-erp');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => resolve(request.result);
      });
      try {
        await new Promise((resolve, reject) => {
          const tx = db.transaction('syncMeta', 'readwrite');
          const store = tx.objectStore('syncMeta');
          const get = store.get('state');
          get.onerror = () => reject(get.error);
          get.onsuccess = () => {
            const state = get.result || { key: 'state', generation: 0, dataGeneration: 0, paused: false, reason: null, maintenance: false, fence: 0, ownerId: null, expiresAt: 0 };
            state.dataGeneration += 1;
            store.put(state);
          };
          tx.oncomplete = resolve;
          tx.onerror = () => reject(tx.error);
        });
      } finally { db.close(); }
    }""")


def update_product_box_in_ui(context, base: str, product_name: str, old_unit: str, new_box_qty: str) -> None:
    editor = context.new_page()
    try:
        editor.goto(base, wait_until="networkidle")
        editor.get_by_role("button", name="更多", exact=True).click()
        editor.locator(".list-item").filter(has_text="商品管理").click()
        editor.locator(".list-item").filter(has_text=product_name).click()
        editor.get_by_label(f"1 箱 = ? {old_unit}", exact=True).fill(new_box_qty)
        editor.get_by_role("button", name="保存", exact=True).click()
        expect(editor.locator(".toast").filter(has_text="已保存").first).to_be_visible()
    finally:
        editor.close()


def update_product_price_in_ui(context, base: str, product_name: str, unit: str, price: str) -> None:
    editor = context.new_page()
    try:
        editor.goto(base, wait_until="networkidle")
        editor.get_by_role("button", name="更多", exact=True).click()
        editor.locator(".list-item").filter(has_text="商品管理").click()
        editor.locator(".list-item").filter(has_text=product_name).click()
        editor.get_by_label(f"零售标价（元 / {unit}）", exact=True).fill(price)
        editor.get_by_role("button", name="保存", exact=True).click()
        expect(editor.locator(".toast").filter(has_text="已保存").first).to_be_visible()
    finally:
        editor.close()


def delete_product_in_ui(context, base: str, product_name: str) -> None:
    editor = context.new_page()
    try:
        editor.goto(base, wait_until="networkidle")
        editor.get_by_role("button", name="更多", exact=True).click()
        editor.locator(".list-item").filter(has_text="商品管理").click()
        editor.locator(".list-item").filter(has_text=product_name).click()
        editor.get_by_role("button", name="删除", exact=True).click()
        editor.get_by_role("dialog").last.get_by_role("button", name="删除", exact=True).click()
        expect(editor.locator(".toast").filter(has_text="已处理").first).to_be_visible()
    finally:
        editor.close()


def archive_product_in_ui(context, base: str, product_name: str) -> None:
    editor = context.new_page()
    try:
        editor.goto(base, wait_until="networkidle")
        editor.get_by_role("button", name="更多", exact=True).click()
        editor.locator(".list-item").filter(has_text="商品管理").click()
        editor.locator(".list-item").filter(has_text=product_name).click()
        editor.get_by_role("button", name="停用", exact=True).click()
        expect(editor.locator(".toast").filter(has_text="已停用").first).to_be_visible()
    finally:
        editor.close()


def add_purchase(page) -> None:
    page.get_by_role("button", name="进货", exact=True).click()
    page.locator(".picker-trigger").first.click()
    product_button = page.locator(".picker .prod-btn").filter(has_text=PRODUCT).first
    expect(product_button).to_be_visible()
    product_button.click()
    quantity = page.get_by_label("数量（挂）", exact=True)
    quantity.fill("")
    quantity.fill("24")
    expect(quantity).to_have_value("24")
    page.get_by_label("进价（元 / 挂）", exact=True).fill("12")
    page.get_by_role("button", name="保存这一条", exact=True).click()
    expect(page.locator(".toast").filter(has_text="已进货").first).to_be_visible()


def open_adjustment_in_another_page(page, base: str) -> None:
    page.goto(base, wait_until="networkidle")
    page.get_by_role("button", name="库存", exact=True).click()
    expect(page.get_by_text("库存总件数", exact=True)).to_be_visible()
    page.locator(".stock-page li").filter(has_text=PRODUCT).click()
    dialog = page.get_by_role("dialog", name=PRODUCT, exact=True)
    details = dialog.locator("details").filter(has_text="更多操作")
    details.locator("summary").click()
    expect(details).to_have_attribute("open", "")
    dialog.get_by_role("button", name="多了（盘盈）", exact=True).click()
    dialog.get_by_label("调整数量（挂）", exact=True).fill("1")
    dialog.get_by_label("原因（可空）", exact=True).fill("另一个页面加货")
    dialog.get_by_role("button", name="记一笔调整", exact=True).click()
    expect(page.get_by_role("dialog")).to_have_count(0)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--base", default="http://127.0.0.1:4182/")
    args = parser.parse_args()
    assert_loopback(args.base)

    errors: list[str] = []
    evidence = Path(tempfile.mkdtemp(prefix="yh-stocktake-"))
    print(f"evidence: {evidence}")

    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        context = browser.new_context(
            viewport={"width": 390, "height": 844},
            device_scale_factor=2,
            locale="zh-CN",
            timezone_id="Asia/Shanghai",
            service_workers="block",
        )
        context.add_init_script("localStorage.setItem('yh-sync-disabled','1')")

        def block_external(route) -> None:
            parsed = urlsplit(route.request.url)
            try:
                local = parsed.hostname == "localhost" or ipaddress.ip_address(parsed.hostname or "").is_loopback
            except ValueError:
                local = parsed.scheme in {"data", "blob"}
            if local:
                route.continue_()
            else:
                route.abort()

        context.route("**/*", block_external)
        page = context.new_page()
        page.on("console", lambda message: errors.append(f"console.{message.type}: {message.text}") if message.type == "error" else None)
        page.on("pageerror", lambda error: errors.append(f"pageerror: {error}"))
        try:
            page.goto(args.base, wait_until="networkidle")
            page.get_by_role("button", name="进货", exact=True).wait_for(timeout=25000)
            add_purchase(page)
            open_stock(page)

            # A product without an opened batch still shows its physical count as zero.
            page.locator(".stock-page li").filter(has_text="二踢脚").click()
            dialog = page.get_by_role("dialog", name="二踢脚", exact=True)
            expect(dialog.get_by_label("整箱（箱）", exact=True)).to_have_value("")
            expect(dialog.get_by_label("散件（个）", exact=True)).to_have_value("")
            dialog.get_by_label("整箱（箱）", exact=True).fill("1")
            dialog.get_by_label("散件（个）", exact=True).fill("0")
            update_product_box_in_ui(context, args.base, "二踢脚", "个", "0")
            expect(dialog).to_contain_text("账面库存已变化，请重新核对")
            dialog.get_by_role("button", name="重新核对", exact=True).click()
            expect(dialog.get_by_label("实际数量（个）", exact=True)).to_have_value("0")
            expect(dialog.get_by_label("旧整箱数量（箱）", exact=True)).to_have_value("1")
            expect(dialog.get_by_role("button", name="保存盘点", exact=True)).to_be_disabled()
            dialog.get_by_label("旧整箱数量（箱）", exact=True).fill("")
            expect(dialog.get_by_role("button", name="保存盘点", exact=True)).to_be_enabled()
            dialog.get_by_role("button", name="保存盘点", exact=True).click()
            expect(page.get_by_role("dialog")).to_have_count(0)
            expect(page.locator(".toast").filter(has_text="数量一致，无需调整").first).to_be_visible()

            # A partially entered product count never leaks into the next product.
            open_product(page)
            dialog = page.get_by_role("dialog", name=PRODUCT, exact=True)
            fill_count(page, "", "7")
            dialog.get_by_role("button", name="关闭", exact=True).click()
            page.locator(".stock-page li").filter(has_text="二踢脚").click()
            dialog = page.get_by_role("dialog", name="二踢脚", exact=True)
            expect(dialog.get_by_label("实际数量（个）", exact=True)).to_have_value("")
            dialog.get_by_role("button", name="关闭", exact=True).click()

            open_product(page)
            dialog = page.get_by_role("dialog", name=PRODUCT, exact=True)
            fill_count(page, "1", "2")
            bump_recovery_generation(page)
            # A normal Dexie product write wakes the live query after the simulated data-generation change.
            update_product_price_in_ui(context, args.base, PRODUCT, "挂", "25.01")
            expect(dialog).to_contain_text("账本已恢复或更换")
            expect(dialog.get_by_label("整箱（箱）", exact=True)).to_have_value("1")
            expect(dialog.get_by_label("散件（挂）", exact=True)).to_have_value("2")
            expect(dialog.get_by_role("button", name="保存盘点", exact=True)).to_be_disabled()
            expect(dialog.get_by_role("button", name="重新核对", exact=True)).to_have_count(0)
            dialog.get_by_role("button", name="关闭", exact=True).click()

            page.locator(".stock-page li").filter(has_text="二踢脚").click()
            dialog = page.get_by_role("dialog", name="二踢脚", exact=True)
            dialog.get_by_label("实际数量（个）", exact=True).fill("0")
            delete_product_in_ui(context, args.base, "二踢脚")
            expect(dialog).to_contain_text("这个商品已删除或停用")
            expect(dialog.get_by_label("实际数量（个）", exact=True)).to_have_value("0")
            expect(dialog.get_by_role("button", name="商品不可用", exact=True)).to_be_disabled()
            deleted_operations = dialog.locator("details").filter(has_text="更多操作")
            deleted_operations.locator("summary").click()
            expect(dialog.get_by_role("button", name="记一笔调整", exact=True)).to_be_disabled()
            expect(dialog.get_by_role("button", name="录入结转库存", exact=True)).to_be_disabled()
            dialog.get_by_role("button", name="关闭", exact=True).evaluate("button => button.click()")

            page.locator(".stock-page li").filter(has_text="加特林").click()
            dialog = page.get_by_role("dialog", name="加特林", exact=True)
            dialog.get_by_label("整箱（箱）", exact=True).fill("0")
            archive_product_in_ui(context, args.base, "加特林")
            expect(dialog).to_contain_text("这个商品已删除或停用")
            expect(dialog.get_by_label("整箱（箱）", exact=True)).to_have_value("0")
            operations_toggle = dialog.locator("details").filter(has_text="更多操作")
            operations_toggle.locator("summary").evaluate("summary => summary.click()")
            expect(dialog.get_by_role("button", name="记一笔调整", exact=True)).to_be_disabled()
            expect(dialog.get_by_role("button", name="录入结转库存", exact=True)).to_be_disabled()
            dialog.get_by_role("button", name="关闭", exact=True).evaluate("button => button.click()")

            open_product(page)
            dialog = page.get_by_role("dialog", name=PRODUCT, exact=True)
            expect(dialog.get_by_label("整箱（箱）", exact=True)).to_have_value("")
            expect(dialog.get_by_label("散件（挂）", exact=True)).to_have_value("")
            expect(dialog.get_by_role("button", name="保存盘点", exact=True)).to_be_disabled()
            fill_count(page, "1", "3")
            expect(dialog.locator(".stocktake-book strong")).to_have_text("1 箱 + 4 挂")
            expect(dialog).to_contain_text("比账面少 1 挂")

            save_evidence(page, evidence, "count-before-recheck")
            second_page = context.new_page()
            open_adjustment_in_another_page(second_page, args.base)
            expect(dialog).to_contain_text("账面库存已变化，请重新核对")
            expect(dialog.get_by_role("button", name="保存盘点", exact=True)).to_be_disabled()
            dialog.get_by_role("button", name="重新核对", exact=True).click()
            expect(dialog.get_by_label("整箱（箱）", exact=True)).to_have_value("1")
            expect(dialog.get_by_label("散件（挂）", exact=True)).to_have_value("3")
            expect(dialog).to_contain_text("比账面少 2 挂")

            before_failure = read_ledger(page)
            page.evaluate("""() => {
              const original = IDBObjectStore.prototype.put;
              IDBObjectStore.prototype.put = function (...args) {
                if (this.name === 'adjustments') {
                  IDBObjectStore.prototype.put = original;
                  throw new DOMException('stocktake write failed', 'QuotaExceededError');
                }
                return original.apply(this, args);
              };
            }""")
            dialog.get_by_role("button", name="保存盘点", exact=True).click()
            expect(dialog).to_contain_text("没记上")
            expect(dialog.get_by_label("整箱（箱）", exact=True)).to_have_value("1")
            expect(dialog.get_by_label("散件（挂）", exact=True)).to_have_value("3")
            expect(dialog.get_by_role("button", name="保存盘点", exact=True)).to_be_enabled()
            expect(dialog).to_contain_text("比账面少 2 挂")
            after_failure = read_ledger(page)
            assert count_adjustments(after_failure) == count_adjustments(before_failure), after_failure["adjustments"]
            assert count_adjustment_outbox(after_failure) == count_adjustment_outbox(before_failure), after_failure["outbox"]

            hold_adjustments(page)
            try:
                dialog.get_by_role("button", name="保存盘点", exact=True).evaluate("button => { button.click(); button.click(); }")
                expect(dialog.get_by_role("button", name=re.compile("保存盘点|保存中"))).to_be_disabled()
                expect(dialog.get_by_label("整箱（箱）", exact=True)).to_be_disabled()
                page.keyboard.press("Escape")
                dialog.get_by_role("button", name="关闭", exact=True).evaluate("button => button.click()")
                expect(page.get_by_role("dialog")).to_have_count(1)
            finally:
                page.evaluate("() => window.__stocktakeReleaseAdjustment?.()")
            page.wait_for_function("() => window.__stocktakeAdjustmentReleased")
            expect(page.get_by_role("dialog")).to_have_count(0)
            saved = save_evidence(page, evidence, "count-shortage-saved")
            assert count_adjustments(saved) == count_adjustments(before_failure) + 1, saved["adjustments"]
            assert count_adjustment_outbox(saved) == count_adjustment_outbox(before_failure) + 1, saved["outbox"]
            correction = next(row for row in saved["adjustments"] if row["productId"] == "sample-1" and row["reason"].startswith("盘点"))
            assert correction["qtyBase"] == -2 and correction["type"] == "loss", correction

            open_product(page)
            dialog = page.get_by_role("dialog", name=PRODUCT, exact=True)
            fill_count(page, "1", "3")
            expect(dialog).to_contain_text("与账面一致")
            equal_before = read_ledger(page)
            dialog.get_by_role("button", name="保存盘点", exact=True).click()
            expect(page.get_by_role("dialog")).to_have_count(0)
            expect(page.locator(".toast").filter(has_text="数量一致，无需调整").first).to_be_visible()
            equal_after = read_ledger(page)
            assert count_adjustments(equal_after) == count_adjustments(equal_before), equal_after["adjustments"]
            assert count_adjustment_outbox(equal_after) == count_adjustment_outbox(equal_before), equal_after["outbox"]
            save_evidence(page, evidence, "count-equal-no-write")

            open_product(page)
            dialog = page.get_by_role("dialog", name=PRODUCT, exact=True)
            fill_count(page, "0", "0")
            expect(dialog).to_contain_text("比账面少 1 箱 + 3 挂")
            dialog.get_by_role("button", name="保存盘点", exact=True).click()
            expect(page.get_by_role("dialog")).to_have_count(0)
            zero_saved = save_evidence(page, evidence, "count-zero-saved")
            assert any(row["productId"] == "sample-1" and row["qtyBase"] == -23 for row in zero_saved["adjustments"]), zero_saved["adjustments"]

            open_product(page)
            dialog = page.get_by_role("dialog", name=PRODUCT, exact=True)
            fill_count(page, "", "1.5")
            expect(dialog).to_contain_text("数量填非负整数")
            expect(dialog.get_by_role("button", name="保存盘点", exact=True)).to_be_disabled()
            invalid_before = read_ledger(page)
            save_evidence(page, evidence, "count-invalid-not-saved")
            assert count_adjustments(invalid_before) == 3, invalid_before["adjustments"]

            # Separate 320px/light/reduced-motion context checks responsive inputs and landscape fit.
            compact_context = browser.new_context(
                viewport={"width": 320, "height": 720},
                device_scale_factor=2,
                locale="zh-CN",
                timezone_id="Asia/Shanghai",
                color_scheme="light",
                reduced_motion="reduce",
                service_workers="block",
            )
            compact_context.add_init_script("localStorage.setItem('yh-sync-disabled','1'); localStorage.setItem('yh-theme','light')")
            compact_context.route("**/*", block_external)
            compact_page = compact_context.new_page()
            compact_page.goto(args.base, wait_until="networkidle")
            notice = compact_page.locator(".toast").get_by_role("button", name="知道了", exact=True)
            if notice.count():
                notice.click()
            open_stock(compact_page)
            open_product(compact_page)
            compact_dialog = compact_page.get_by_role("dialog", name=PRODUCT, exact=True)
            expect(compact_dialog.get_by_label("整箱（箱）", exact=True)).to_be_visible()
            expect(compact_dialog.get_by_label("散件（挂）", exact=True)).to_be_visible()
            compact_metrics = compact_dialog.evaluate("""dialog => ({
              scrollWidth: dialog.scrollWidth,
              clientWidth: dialog.clientWidth,
              fields: [...dialog.querySelectorAll('.stocktake-count-input')].map(input => {
                const rect = input.getBoundingClientRect();
                return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height };
              })
            })""")
            assert compact_metrics["scrollWidth"] <= compact_metrics["clientWidth"] + 1, compact_metrics
            assert all(field["left"] >= 0 and field["right"] <= 320 and field["height"] >= 44 for field in compact_metrics["fields"]), compact_metrics
            compact_page.screenshot(path=str(evidence / "count-320-light.png"), full_page=True)
            compact_page.set_viewport_size({"width": 844, "height": 390})
            expect(compact_page.get_by_role("button", name="保存盘点", exact=True)).to_be_visible()
            landscape_width = compact_page.locator(".glass-sheet").evaluate("el => ({scrollWidth: el.scrollWidth, clientWidth: el.clientWidth})")
            assert landscape_width["scrollWidth"] <= landscape_width["clientWidth"] + 1, landscape_width
            compact_page.screenshot(path=str(evidence / "count-landscape-light.png"), full_page=True)
            compact_context.close()
        except Exception as error:  # noqa: BLE001 - preserve browser evidence on failure
            errors.append(f"assertion: {error}")
            try:
                page.screenshot(path=str(evidence / "failure.png"), full_page=True)
                (evidence / "failure.json").write_text(
                    json.dumps({"error": str(error), "ledger": read_ledger(page)}, ensure_ascii=False, indent=2),
                    encoding="utf-8",
                )
            except Exception as evidence_error:  # noqa: BLE001
                errors.append(f"evidence: {evidence_error}")
        finally:
            browser.close()

    if errors:
        print("FAILED:")
        for error in errors:
            print("  ", error)
        return 1
    print("OK: direct count, stale-baseline recheck, atomic retry, equality, and zero-count paths")
    return 0


if __name__ == "__main__":
    sys.exit(main())
