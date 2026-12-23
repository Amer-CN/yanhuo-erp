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
        print("[0] 轻玻璃材质")
        dark_material = page.evaluate(
            """() => {
                const card = document.querySelector('.glass-card.card-pad');
                const tab = document.querySelector('.glass-tab-bar.glass-tab-bar--floating');
                const alpha = (color) => {
                    const channels = color.match(/[\\d.]+/g)?.map(Number) ?? [];
                    return channels.length > 3 ? channels[3] : 1;
                };
                const cardStyle = getComputedStyle(card);
                const tabStyle = getComputedStyle(tab);
                return {
                    cardAlpha: alpha(cardStyle.backgroundColor),
                    cardBlur: cardStyle.backdropFilter,
                    cardShadow: cardStyle.boxShadow,
                    tabAlpha: alpha(getComputedStyle(tab).getPropertyValue('--gl-surface-4')),
                    tabGradient: tabStyle.backgroundImage,
                    tabBlur: tabStyle.backdropFilter,
                };
            }"""
        )
        check("dark cards use translucent glass", dark_material["cardAlpha"] < 1, str(dark_material))
        check("dark cards restore blur and inset depth", dark_material["cardBlur"] != "none" and dark_material["cardShadow"] != "none", str(dark_material))
        check("dark floating navigation uses translucent glass", dark_material["tabAlpha"] < 1 and dark_material["tabGradient"] != "none", str(dark_material))
        light_context = browser.new_context(viewport={"width": 390, "height": 844}, reduced_motion="reduce")
        light_context.add_init_script("localStorage.setItem('yh-sync-disabled','1');localStorage.setItem('yh-theme','light')")
        light_page = light_context.new_page()
        light_page.goto(BASE, wait_until="networkidle")
        expect(light_page.get_by_role("heading", name="记账", exact=True)).to_be_visible()
        light_alpha = light_page.locator(".glass-card.card-pad").first.evaluate(
            "e => { const n = getComputedStyle(e).backgroundColor.match(/[\\d.]+/g).map(Number); return n.length > 3 ? n[3] : 1; }"
        )
        check("light cards use translucent glass", light_alpha < 1, str(light_alpha))
        light_page.get_by_role("button", name="库存", exact=True).click()
        stock_value = light_page.locator(".stat .v").first
        expect(stock_value).to_be_visible()
        light_page.set_viewport_size({"width": 320, "height": 720})
        light_page.wait_for_function("innerWidth === 320")
        light_page.evaluate("document.documentElement.style.fontSize='200%'")
        # Synthetic display-only boundary: a long total must wrap rather than be clipped.
        # No ledger rows or cloud settings are changed.
        stock_layout = stock_value.evaluate(
            """e => {
                e.textContent = '999999999999.99';
                return { scroll: e.scrollWidth, client: e.clientWidth };
            }"""
        )
        check("320px enlarged stock total wraps without clipping", stock_layout["scroll"] <= stock_layout["client"] + 1, str(stock_layout))
        light_context.close()
        check("record page has no bottom action dock", page.locator(".record-dock").count() == 0)
        check("record page has no shell action row", page.locator(".app-actionbar").count() == 0)
        check("empty record state retains its record action", page.get_by_role("button", name="记一笔", exact=True).count() == 1)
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
        page.wait_for_function("innerWidth === 320")
        overflow = page.evaluate("document.documentElement.scrollWidth > innerWidth || document.querySelector('.app-main').scrollWidth > document.querySelector('.app-main').clientWidth + 1")
        check("320px enlarged home does not overflow horizontally", not overflow)
        check("enlarged record action stays reachable", page.get_by_role("button", name="记一笔", exact=True).last.is_visible())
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
        contrast_surface = page.locator(".glass-card.card-pad").first.evaluate(
            """e => {
                const style = getComputedStyle(e);
                const channels = style.backgroundColor.match(/[\\d.]+/g).map(Number);
                return { alpha: channels.length > 3 ? channels[3] : 1, blur: style.backdropFilter };
            }"""
        )
        check("increased contrast uses an opaque card surface", contrast_surface["alpha"] == 1, str(contrast_surface))
        check("increased contrast disables card blur", contrast_surface["blur"] == "none", str(contrast_surface))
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

        def continue_product_editing():
            # Closing the confirmation reclaims a same-document history entry asynchronously.
            # Wait for its actual popstate before issuing another Escape/back/navigation action.
            page.evaluate("""() => {
                window.__higConfirmationPop = false;
                window.addEventListener('popstate', () => { window.__higConfirmationPop = true; }, { once: true });
            }""")
            page.get_by_role("button", name="继续编辑", exact=True).click()
            page.wait_for_function("window.__higConfirmationPop === true")
            expect(page.get_by_role("heading", name="放弃商品编辑？", exact=True)).to_have_count(0)

        continue_product_editing()
        expect(name).to_have_value("临时未保存商品")
        check("close confirmation preserves dirty product values", name.input_value() == "临时未保存商品")
        page.keyboard.press("Escape")
        expect(page.get_by_role("heading", name="放弃商品编辑？", exact=True)).to_be_visible()
        continue_product_editing()
        page.keyboard.press("Escape")
        expect(page.get_by_role("heading", name="放弃商品编辑？", exact=True)).to_be_visible()
        continue_product_editing()
        page.locator(".glass-sheet-overlay").evaluate("e => e.click()")
        expect(page.get_by_role("heading", name="放弃商品编辑？", exact=True)).to_be_visible()
        check("overlay close is guarded", True)
        continue_product_editing()
        page.go_back(wait_until="domcontentloaded")
        expect(page.get_by_role("heading", name="放弃商品编辑？", exact=True)).to_be_visible()
        check("browser back close is guarded", True)
        page.get_by_role("button", name="放弃", exact=True).click()
        page.wait_for_function("!history.state?.__yhSheet && !document.querySelector('.glass-sheet')")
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
        print("[5] 进货保存按钮位于表单内容流")
        page.get_by_role("button", name="返回", exact=True).click()
        page.get_by_role("button", name="进货", exact=True).click()
        save_button = page.get_by_role("button", name="保存这一条", exact=True)
        expect(save_button).to_be_visible()
        purchase_layout = page.evaluate(
            """() => {
                const save = [...document.querySelectorAll('button')].find((el) => el.textContent.trim() === '保存这一条');
                const note = [...document.querySelectorAll('.tiny-text')].find((el) => el.textContent.includes('照着纸质送货单一条条录'));
                const today = [...document.querySelectorAll('.glass-list__title')].find((el) => el.textContent.includes('今天已录'));
                return {
                    inFormCard: !!save?.closest('.glass-card.card-pad'),
                    followsFormNote: !!save && !!note && !!(note.compareDocumentPosition(save) & Node.DOCUMENT_POSITION_FOLLOWING),
                    precedesTodayList: !!save && !!today && !!(save.compareDocumentPosition(today) & Node.DOCUMENT_POSITION_FOLLOWING),
                    minHeight: save ? parseFloat(getComputedStyle(save).minHeight) : 0,
                    shellActionRows: document.querySelectorAll('.app-actionbar').length,
                    viewportOverflow: document.documentElement.scrollWidth > innerWidth,
                };
            }"""
        )
        check("purchase save remains in its form card", purchase_layout["inFormCard"], str(purchase_layout))
        check("purchase save follows form fields and precedes today list", purchase_layout["followsFormNote"] and purchase_layout["precedesTodayList"], str(purchase_layout))
        check("purchase save is at least 44px and no bottom row remains", purchase_layout["minHeight"] >= 44 and purchase_layout["shellActionRows"] == 0, str(purchase_layout))
        page.set_viewport_size({"width": 320, "height": 720})
        page.wait_for_function("innerWidth === 320")
        narrow_purchase_overflow = page.evaluate("document.documentElement.scrollWidth > innerWidth || document.querySelector('.app-main').scrollWidth > document.querySelector('.app-main').clientWidth + 1")
        check("320px purchase form and save action do not overflow", not narrow_purchase_overflow)
        context.close()

        print("[6] 非空记账标题操作在320px/200%下可达")
        populated_context = browser.new_context(viewport={"width": 390, "height": 844}, reduced_motion="reduce")
        populated_context.add_init_script(
            "localStorage.setItem('yh-sync-disabled','1');localStorage.setItem('yh-theme','dark');sessionStorage.setItem('yh-sample-toast-shown','1')"
        )
        populated_page = populated_context.new_page()
        populated_page.goto(BASE, wait_until="networkidle")
        populated_page.get_by_role("button", name="记一笔", exact=True).last.click()
        populated_page.get_by_role("button", name="添加商品").first.click()
        populated_page.get_by_role("button", name="大地红 1000 响", exact=False).first.click()
        populated_page.get_by_role("button", name="完成（回单据）").click()
        populated_page.get_by_role("button", name="保存并记下一单").click()
        expect(populated_page.get_by_text("已记 1 单", exact=False)).to_be_visible(timeout=5000)
        populated_page.wait_for_selector(".glass-sheet", timeout=5000)
        populated_page.wait_for_timeout(400)
        finish_picker = populated_page.get_by_role("button", name="完成（回单据）")
        if finish_picker.is_visible():
            finish_picker.click()
            populated_page.wait_for_timeout(300)
        populated_page.get_by_role("button", name="返回", exact=True).click()
        populated_action = populated_page.locator(".form-head--inset").get_by_role("button", name="记一笔", exact=True)
        expect(populated_action).to_be_visible()
        populated_normal_root = populated_page.evaluate("parseFloat(getComputedStyle(document.documentElement).fontSize)")
        populated_page.evaluate("document.documentElement.style.fontSize='200%'")
        populated_page.set_viewport_size({"width": 320, "height": 720})
        populated_page.wait_for_function("innerWidth === 320")
        populated_rect = populated_action.evaluate(
            """e => {
                const r = e.getBoundingClientRect();
                const card = e.closest('.glass-card').getBoundingClientRect();
                return { width: r.width, height: r.height,
                    rootFont: parseFloat(getComputedStyle(document.documentElement).fontSize),
                    withinCard: r.left >= card.left && r.right <= card.right };
            }"""
        )
        populated_overflow = populated_page.evaluate(
            "document.documentElement.scrollWidth > innerWidth || document.querySelector('.app-main').scrollWidth > document.querySelector('.app-main').clientWidth + 1"
        )
        check(
            "320px enlarged populated record action remains in card and 44px",
            populated_rect["withinCard"] and populated_rect["width"] >= 44 and populated_rect["height"] >= 44
            and populated_rect["rootFont"] >= populated_normal_root * 1.95 and not populated_overflow,
            f"rect={populated_rect}, overflow={populated_overflow}",
        )
        populated_action.click()
        expect(populated_page.get_by_role("heading", name="记一笔", exact=True)).to_be_visible()
        check("populated record action opens a new record", True)
        populated_context.close()
        browser.close()
    if failures:
        raise AssertionError("HIG regressions: " + ", ".join(failures))


if __name__ == "__main__":
    main()
