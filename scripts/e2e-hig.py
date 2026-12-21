"""Local-only HIG regression: text scaling, adaptive layout, forms and appearance.

Run with a local Vite server: python scripts/e2e-hig.py http://127.0.0.1:5173/
All contexts disable cloud sync before app code runs; no real ledger is used.
"""

import sys
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:5173/"
if urlparse(BASE).hostname not in {"127.0.0.1", "localhost", "::1"}:
    raise SystemExit("This regression only runs against loopback")


def main():
    failures = []

    def check(label, condition, detail=""):
        print(f"{'PASS' if condition else 'FAIL'} {label} {detail}", flush=True)
        if not condition:
            failures.append(label)

    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        context = browser.new_context(viewport={"width": 390, "height": 844}, reduced_motion="reduce")
        context.add_init_script("localStorage.setItem('yh-sync-disabled','1');localStorage.setItem('yh-theme','dark')")
        page = context.new_page()
        page.goto(BASE, wait_until="networkidle")
        expect(page.get_by_role("heading", name="记账", exact=True)).to_be_visible()
        print("[0] 可操作提示持久性")
        expect(page.get_by_role("button", name="知道了", exact=True)).to_be_visible(timeout=10000)
        page.wait_for_timeout(3000)
        check("action toast stays visible until user acts", page.get_by_role("button", name="知道了", exact=True).is_visible())
        expect(page.get_by_role("button", name="关闭", exact=True)).to_be_visible()
        page.get_by_role("button", name="关闭", exact=True).click()
        expect(page.get_by_role("button", name="知道了", exact=True)).to_have_count(0)
        check("persistent action toast can be closed", True)
        title = page.locator(".app-nav h1")
        before = title.evaluate("e => parseFloat(getComputedStyle(e).fontSize)")
        page.evaluate("document.documentElement.style.fontSize='200%'")
        page.wait_for_timeout(100)
        after = title.evaluate("e => parseFloat(getComputedStyle(e).fontSize)")
        check("text follows 200% root size", after >= before * 1.95, f"{before} -> {after}")
        page.set_viewport_size({"width": 320, "height": 720})
        overflow = page.evaluate("document.documentElement.scrollWidth > innerWidth || document.querySelector('.app-main').scrollWidth > document.querySelector('.app-main').clientWidth + 1")
        check("320px enlarged home does not overflow horizontally", not overflow)
        check("enlarged action stays reachable", page.locator(".record-dock .glass-btn").is_visible())
        page.evaluate("document.documentElement.style.fontSize=''")
        page.set_viewport_size({"width": 844, "height": 390})
        page.reload(wait_until="networkidle")
        landscape = page.evaluate("document.documentElement.scrollWidth <= innerWidth && document.querySelector('.glass-tab-bar-dock').getBoundingClientRect().height < innerHeight / 2")
        check("phone landscape keeps content and compact navigation reachable", landscape)
        page.set_viewport_size({"width": 1024, "height": 768})
        page.reload(wait_until="networkidle")
        main_width = page.locator(".app-main").bounding_box()["width"]
        nav_box = page.get_by_role("navigation", name="主导航").bounding_box()
        check("regular width uses wider content", main_width > 560, str(main_width))
        check("regular width navigation adapts vertically", nav_box["height"] > nav_box["width"], str(nav_box))
        page.set_viewport_size({"width": 390, "height": 844})
        page.reload(wait_until="networkidle")
        normal_border = page.locator(".glass-card").first.evaluate("e=>getComputedStyle(e).borderColor")
        page.emulate_media(contrast="more")
        page.reload(wait_until="networkidle")
        contrast_border = page.locator(".glass-card").first.evaluate("e=>getComputedStyle(e).borderColor")
        check("increased contrast strengthens borders", contrast_border != normal_border, f"{normal_border} -> {contrast_border}")
        page.get_by_role("button", name="更多", exact=True).click()
        page.get_by_text("商品管理", exact=True).click()
        expect(page.get_by_role("searchbox", name="搜商品", exact=True)).to_be_visible()
        search_position = page.get_by_role("searchbox", name="搜商品", exact=True).evaluate("e=>getComputedStyle(e.closest('.row-between')).position")
        check("product search toolbar stays pinned", search_position == "sticky", search_position)

        print("[3] 商品表单未保存保护")
        page.get_by_role("button", name="新建", exact=True).click()
        name = page.get_by_role("textbox", name="商品名", exact=True)
        page.evaluate("document.documentElement.style.fontSize='200%'")
        sheet = page.locator(".glass-sheet[role=dialog]")
        scaled = sheet.evaluate("e=>({scroll:e.scrollWidth,client:e.clientWidth,body:e.querySelector('.glass-sheet__body').scrollHeight,footer:e.querySelector('.glass-sheet__actions').getBoundingClientRect().height})")
        check("200% product form wraps without horizontal clipping", scaled["scroll"] <= scaled["client"] + 1, str(scaled))
        check("200% product form retains scrolling body and actions", scaled["body"] > 0 and scaled["footer"] > 0, str(scaled))
        page.evaluate("document.documentElement.style.fontSize=''")
        name.fill("临时未保存商品")
        page.get_by_role("button", name="关闭", exact=True).click()
        expect(page.get_by_role("heading", name="放弃商品编辑？", exact=True)).to_be_visible()
        page.get_by_role("button", name="继续编辑", exact=True).click()
        expect(name).to_have_value("临时未保存商品")
        check("close confirmation preserves dirty product values", name.input_value() == "临时未保存商品")
        page.keyboard.press("Escape")
        expect(page.get_by_role("heading", name="放弃商品编辑？", exact=True)).to_be_visible()
        page.get_by_role("button", name="继续编辑", exact=True).click()
        page.keyboard.press("Escape")
        expect(page.get_by_role("heading", name="放弃商品编辑？", exact=True)).to_be_visible()
        page.get_by_role("button", name="继续编辑", exact=True).click()
        page.locator(".glass-sheet-overlay").evaluate("e => e.click()")
        expect(page.get_by_role("heading", name="放弃商品编辑？", exact=True)).to_be_visible()
        check("overlay close is guarded", True)
        page.get_by_role("button", name="继续编辑", exact=True).click()
        page.go_back(wait_until="domcontentloaded")
        expect(page.get_by_role("heading", name="放弃商品编辑？", exact=True)).to_be_visible()
        check("browser back close is guarded", True)
        page.get_by_role("button", name="放弃", exact=True).click()
        expect(page.get_by_role("searchbox", name="搜商品", exact=True)).to_be_visible()
        check("Escape discard requires explicit confirmation", True)

        print("[4] 系统外观")
        page.get_by_role("button", name="返回", exact=True).click()
        page.get_by_role("button", name="更多", exact=True).click()
        page.get_by_text("设置与同步", exact=True).click()
        page.get_by_role("button", name="跟随系统", exact=True).click()
        page.emulate_media(color_scheme="light")
        page.wait_for_function("document.documentElement.dataset.theme === 'light'")
        check("system light appearance follows OS", page.locator("html").get_attribute("data-theme") == "light")
        page.emulate_media(color_scheme="dark")
        page.wait_for_function("document.documentElement.dataset.theme === 'dark'")
        check("system dark appearance follows OS", page.locator("html").get_attribute("data-theme") == "dark")
        page.get_by_role("button", name="浅色", exact=True).click()
        page.emulate_media(color_scheme="dark")
        page.wait_for_timeout(100)
        check("explicit appearance overrides OS", page.locator("html").get_attribute("data-theme") == "light")
        context.close()
        browser.close()
    if failures:
        raise AssertionError("HIG regressions: " + ", ".join(failures))


if __name__ == "__main__":
    main()
