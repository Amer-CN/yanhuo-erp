"""结转库存端到端回归：库存详情录入、重复点击防护、进货统计隔离。

用法（先使用仓库已有 dev 服务）：
    python scripts/e2e-opening-stock.py --base http://127.0.0.1:5173/
"""

from __future__ import annotations

import argparse
import ipaddress
import sys
from urllib.parse import urlsplit

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
sys.stderr.reconfigure(encoding="utf-8", errors="replace")

from playwright.sync_api import expect, sync_playwright


def _is_loopback_host(hostname: str | None) -> bool:
    if hostname == "localhost":
        return True
    try:
        return ipaddress.ip_address(hostname or "").is_loopback
    except ValueError:
        return False


def is_loopback_base(base: str) -> bool:
    parsed = urlsplit(base)
    return (
        parsed.scheme in {"http", "https"}
        and _is_loopback_host(parsed.hostname)
        and parsed.username is None
        and parsed.password is None
    )


def is_allowed_request_url(url: str) -> bool:
    parsed = urlsplit(url)
    if parsed.scheme in {"data", "blob"}:
        return True
    return (
        parsed.scheme in {"http", "https"}
        and _is_loopback_host(parsed.hostname)
        and parsed.username is None
        and parsed.password is None
    )


def expect_text(page, text: str, timeout: int = 8000) -> None:
    page.get_by_text(text, exact=False).first.wait_for(timeout=timeout)


def open_stock_details(page, title: str) -> None:
    dialog = page.get_by_role("dialog")
    details = dialog.locator("details").filter(has_text=title)
    if not details.evaluate("element => element.open"):
        page.locator(".glass-sheet__body").evaluate("element => { element.scrollTop = element.scrollHeight; }")
        details.locator("summary").evaluate("element => element.click()")
    expect(details).to_have_attribute("open", "")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--base", default="http://127.0.0.1:5173/")
    args = parser.parse_args()
    if not is_loopback_base(args.base):
        raise ValueError(f"只允许访问本机回环测试地址：{args.base}")

    errors: list[str] = []
    with sync_playwright() as p:
        browser = p.chromium.launch()
        context = browser.new_context(
            viewport={"width": 390, "height": 844},
            device_scale_factor=2,
            locale="zh-CN",
            timezone_id="Asia/Shanghai",
        )
        # Must run before app bootstrap so sync never reaches a real ledger.
        context.add_init_script("localStorage.setItem('yh-sync-disabled','1')")
        context.route("**/*", lambda route: route.continue_() if is_allowed_request_url(route.request.url) else route.abort())
        page = context.new_page()
        page.on(
            "console",
            lambda message: errors.append(f"console.{message.type}: {message.text}")
            if message.type == "error"
            else None,
        )
        page.on("pageerror", lambda error: errors.append(f"pageerror: {error}"))

        page.goto(args.base, wait_until="networkidle")
        page.get_by_role("button", name="库存").wait_for(timeout=25000)
        page.get_by_role("button", name="库存").click()
        expect_text(page, "库存总件数")

        # The seeded product has boxQty=20; enter five basic units, not a box.
        product_row = page.locator(".list-item", has_text="大地红 1000 响").first
        product_row.wait_for(timeout=8000)
        product_row.click()
        dialog = page.get_by_role("dialog")
        batches = dialog.locator("details").filter(has=page.locator("summary", has_text="查看批次"))
        batches.locator("summary").click()
        expect_text(page, "批次明细")
        operations = dialog.locator("details").filter(has=page.locator("summary", has_text="更多操作"))
        operations.locator("summary").click()
        page.get_by_role("button", name="录入结转库存").wait_for(timeout=5000)

        page.get_by_role("button", name="录入结转库存").click()
        units = page.get_by_role("group", name="结转单位")
        units.get_by_role("button", name="按挂").evaluate("(el) => el.click()")
        quantity = page.get_by_label("结转数量（挂）")
        quantity.fill("0")
        page.get_by_role("button", name="保存结转库存").click()
        expect_text(page, "数量要大于 0")
        if quantity.input_value() != "0":
            raise AssertionError("校验失败时应保留结转数量")

        # A rejected decimal must not commit the previous valid quantity.
        quantity.fill("5")
        quantity.fill("5.5")
        expect_text(page, "数量填整数")
        page.get_by_role("button", name="保存结转库存").evaluate("(el) => el.click()")
        if page.get_by_text("上年结转 · 零成本", exact=True).count() != 0:
            raise AssertionError("小数输入不应提交上一次的合法数量")
        expect_text(page, "数量填整数")
        if quantity.input_value() != "5":
            raise AssertionError("小数拒绝时应保留上一次合法输入")

        # Four-digit normalization must not turn 10000 into a valid 1000-unit save.
        quantity.fill("10000")
        page.get_by_role("button", name="保存结转库存").evaluate("(el) => el.click()")
        if page.get_by_text("上年结转 · 零成本", exact=True).count() != 0:
            raise AssertionError("超长数量不应创建结转批次")
        expect_text(page, "最多 4 位（9999）")
        if quantity.input_value() != "1000":
            raise AssertionError("超长数量应保留归一化输入并明确提示")
        page.get_by_role("dialog").get_by_role("button", name="关闭", exact=True).evaluate("(el) => el.click()")
        expect(page.locator(".stocktake-book strong")).to_have_text("0 挂")
        open_stock_details(page, "更多操作")
        physical_count = page.get_by_label("散件（挂）", exact=True)
        physical_count.fill("7")
        page.get_by_role("button", name="录入结转库存").evaluate("(el) => el.click()")
        expect(physical_count).to_be_hidden()
        quantity = page.get_by_label("结转数量（挂）")
        quantity.fill("5")
        page.locator(".glass-sheet__body").evaluate("(el) => { el.scrollTop = el.scrollHeight }")
        save = page.get_by_role("button", name="保存结转库存")
        save.evaluate("(el) => { el.click(); el.click() }")

        # Exactly one successful write: stock grows by five base units and the
        # detail keeps the fixed zero-cost origin label.
        expect(page.get_by_role("dialog")).to_contain_text("库存已变化，请重新核对")
        page.get_by_role("button", name="重新核对", exact=True).evaluate("button => button.click()")
        expect(page.locator(".stocktake-book strong")).to_have_text("5 挂")
        expect(page.get_by_label("散件（挂）", exact=True)).to_have_value("7")
        page.get_by_role("dialog").get_by_role("button", name="关闭", exact=True).evaluate("button => button.click()")
        page.locator(".stock-page li").filter(has_text="大地红 1000 响").click()
        open_stock_details(page, "查看批次")
        expect_text(page, "上年结转 · 零成本")
        expect_text(page, "剩 5 挂")
        if page.get_by_text("上年结转 · 零成本", exact=True).count() != 1:
            raise AssertionError("快速双击保存应只创建一条结转批次")

        # The whole-box mode must convert one 20-unit box into 20 base units.
        open_stock_details(page, "更多操作")
        page.get_by_role("button", name="录入结转库存").evaluate("(el) => el.click()")
        units = page.get_by_role("group", name="结转单位")
        units.get_by_role("button", name="按箱（1箱=20挂）").evaluate("(el) => el.click()")
        page.get_by_label("结转数量（箱）").fill("1")
        page.get_by_role("button", name="保存结转库存").evaluate("(el) => el.click()")
        expect(page.get_by_role("dialog")).to_contain_text("库存已变化，请重新核对")
        page.get_by_role("button", name="重新核对", exact=True).evaluate("button => button.click()")
        expect(page.locator(".stocktake-book strong")).to_have_text("1 箱 + 5 挂")
        page.get_by_role("dialog").get_by_role("button", name="关闭", exact=True).evaluate("button => button.click()")
        page.locator(".stock-page li").filter(has_text="大地红 1000 响").click()
        open_stock_details(page, "查看批次")
        expect_text(page, "剩 1 箱")
        if page.get_by_text("上年结转 · 零成本", exact=True).count() != 2:
            raise AssertionError("按箱录入应再新增一条结转批次")
        if page.locator(".stocktake-book strong").inner_text() != "1 箱 + 5 挂":
            raise AssertionError("整箱数量未换算成基本单位库存")

        # Opening batches are excluded from today's purchase count/details.
        page.get_by_role("dialog").get_by_role("button", name="关闭", exact=True).evaluate("button => button.click()")
        page.get_by_role("button", name="进货").click()
        expect_text(page, "今天已录 0 条")
        page.get_by_role("button", name="今天已录 0 条").click()
        expect_text(page, "今天还没录进货")
        if page.get_by_text("上年结转 · 零成本", exact=True).count() != 0:
            raise AssertionError("结转批次不应出现在今天进货明细")

        browser.close()

    if errors:
        print("\n!! 浏览器报错：")
        for error in errors:
            print("   ", error)
        return 1
    print("OK：结转库存单次保存、零成本批次与进货统计隔离通过")
    return 0


if __name__ == "__main__":
    sys.exit(main())
