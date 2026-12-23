"""端到端冒烟测试（v2 场次记账）：开单 → 进货 → 库存 → 报表 → 商品 → 设置。
用法（先 pnpm dev）：
    python scripts/e2e-smoke.py
"""

import os
import sys

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
sys.stderr.reconfigure(encoding="utf-8", errors="replace")

from playwright.sync_api import expect, sync_playwright

from e2e_util import wait_for_save_receipt, wait_for_toast

BASE = os.environ.get("SMOKE_BASE", "http://127.0.0.1:5173/")
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
OUT = os.path.join(ROOT, "docs", "screenshots", "e2e")
os.makedirs(OUT, exist_ok=True)

errors: list[str] = []


def shot(page, name: str) -> None:
    page.screenshot(path=os.path.join(OUT, name))
    print(f"  screenshot -> docs/screenshots/e2e/{name}")


def expect_text(page, text: str, timeout: int = 8000) -> None:
    try:
        page.get_by_text(text, exact=False).first.wait_for(timeout=timeout)
    except Exception as exc:  # noqa: BLE001
        shot(page, f"FAIL-{text[:12]}.png")
        errors.append(f"找不到文本：{text}")
        raise AssertionError(f"找不到文本：{text}") from exc


def add_product(page, name: str) -> None:
    page.get_by_role("button", name=name, exact=False).first.click()
    page.wait_for_timeout(150)


def main() -> int:
    with sync_playwright() as p:
        browser = p.chromium.launch()
        ctx = browser.new_context(
            viewport={"width": 390, "height": 844},
            device_scale_factor=2,
            locale="zh-CN",
            timezone_id="Asia/Shanghai",
        )
        page = ctx.new_page()
        ctx.add_init_script(
            "localStorage.setItem('yh-sync-disabled','1');"
            "sessionStorage.setItem('yh-sample-toast-shown','1')"
        )
        page.on(
            "console",
            lambda m: errors.append(f"console.{m.type}: {m.text}") if m.type == "error" else None,
        )
        page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))

        page.goto(BASE, wait_until="networkidle")
        print("[1] 首屏")
        page.get_by_role("button", name="记一笔").last.wait_for(timeout=25000)
        expect_text(page, "还没开张")
        shot(page, "01-首屏.png")

        print("[2] 记一笔（两种商品）")
        page.get_by_role("button", name="记一笔").last.click()
        page.get_by_role("button", name="添加商品").first.wait_for(timeout=5000)
        page.get_by_role("button", name="添加商品").first.click()
        expect_text(page, "选商品")
        add_product(page, "大地红 1000 响")
        add_product(page, "二踢脚")
        page.get_by_role("button", name="完成（回单据）").click()
        expect_text(page, "成交金额")
        shot(page, "02-记一笔.png")
        page.get_by_role("button", name="保存并记下一单").click()
        # 2026-11-12（P3）：连续开单的回执改到底栏内联（.record-receipt），
        # 不再是浮层 Toast —— Toast 会压住保存后自动弹开的选商品层标题。
        # 文案仍是「已记 1 单 ¥xx.xx」，断言口径不变。
        if wait_for_save_receipt(page, "已记 1 单") is None:
            shot(page, "FAIL-已记回执.png")
            errors.append("保存后底栏没有出现「已记 1 单」回执")
        expect_text(page, "已记 1 单")
        # 自动重开的选商品层要 600ms 后才弹（P1：原来 30ms 会被连点穿透）
        page.wait_for_selector(".glass-sheet", timeout=5000)
        page.wait_for_timeout(500)
        # 「保存并记下一单」会顺带重开选商品弹层（连续开单设计，RecordEditor.tsx
        # 里 setPickOpen(true)），弹层遮罩会挡住「返回」，先关掉它再返回。
        finish = page.get_by_role("button", name="完成（回单据）")
        if finish.is_visible():
            finish.click()
            page.wait_for_timeout(300)
        page.get_by_role("button", name="返回").click()
        page.wait_for_timeout(400)
        expect_text(page, "¥26.50")
        expect(page.locator(".record-dock")).to_have_count(0)
        expect(page.locator(".app-actionbar")).to_have_count(0)
        expect(
            page.locator(".form-head--inset").get_by_role("button", name="记一笔", exact=True)
        ).to_be_visible()
        shot(page, "03-已记一单.png")

        print("[3] 进货")
        # 连续开单结果在编辑页底栏内联；首屏一次性示例提示已由测试上下文标记为已看过。
        page.get_by_role("button", name="进货").click()
        # 2026-11-12：进货页的 1×1 隐藏 <select> 兼容通道已删除（技术债）。
        # 选商品改走真实交互路径：点「选择商品…」触发按钮 → 在弹出的
        # ProductPicker 里点第一个商品（pick 模式点一下就回填并关闭）。
        page.locator(".picker-trigger").first.click()
        page.wait_for_selector(".picker .prod-btn", timeout=5000)
        page.locator(".picker .prod-btn").first.click()
        page.wait_for_selector(".picker", state="detached", timeout=5000)
        # ProductPicker intentionally focuses quantity on the next animation frame. Wait for that
        # handoff before filling fields, or a slow CI frame can steal focus back while the next
        # fill runs (the old selector-only sequence intermittently entered `12` into quantity).
        qty_input = page.get_by_label("数量（挂）", exact=True)
        cost_input = page.get_by_label("进价（元 / 挂）", exact=True)
        expect(qty_input).to_be_focused(timeout=5000)
        qty_input.fill("3")
        expect(qty_input).to_have_value("3")
        cost_input.fill("12")
        expect(cost_input).to_have_value("12")
        save_button = page.get_by_role("button", name="保存这一条", exact=True)
        save_layout = save_button.evaluate(
            """button => {
                const note = [...document.querySelectorAll('.tiny-text')].find(el => el.textContent.includes('照着纸质送货单一条条录'));
                const today = [...document.querySelectorAll('.glass-list__title')].find(el => el.textContent.includes('今天已录'));
                return {
                    inFormCard: !!button.closest('.glass-card.card-pad'),
                    followsFormNote: !!note && !!(note.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING),
                    precedesTodayList: !!today && !!(button.compareDocumentPosition(today) & Node.DOCUMENT_POSITION_FOLLOWING),
                    minHeight: parseFloat(getComputedStyle(button).minHeight),
                    shellActionRows: document.querySelectorAll('.app-actionbar').length,
                };
            }"""
        )
        assert save_layout["inFormCard"] and save_layout["followsFormNote"] and save_layout["precedesTodayList"], save_layout
        assert save_layout["minHeight"] >= 44 and save_layout["shellActionRows"] == 0, save_layout
        shot(page, "04-进货.png")
        save_button.click()
        # 上一条「已记 1 单」的撤销 toast 会先被读到；等目标文案出现再断言
        ptoast = wait_for_toast(page, "已进货")
        if ptoast is None:
            shot(page, "FAIL-进货toast.png")
            errors.append("进货后没有出现「已进货」提示")
        print("    toast:", ptoast)

        print("[4] 库存")
        page.get_by_role("button", name="库存").click()
        expect_text(page, "库存总件数")
        page.wait_for_timeout(300)
        shot(page, "05-库存.png")

        print("[5] 报表")
        page.get_by_role("button", name="报表").click()
        expect_text(page, "销售额")
        expect_text(page, "¥26.50")
        page.wait_for_timeout(300)
        shot(page, "06-报表.png")

        print("[6] 商品管理")
        page.get_by_role("button", name="更多").click()
        expect_text(page, "商品管理")
        page.locator(".list-item", has_text="商品管理").click()
        expect_text(page, "新建")
        page.wait_for_timeout(300)
        shot(page, "07-商品.png")

        print("[7] 设置")
        page.locator(".back-btn").click()
        page.locator(".list-item", has_text="设置与同步").click()
        expect_text(page, "导出备份")
        page.wait_for_timeout(300)
        shot(page, "08-设置.png")

        browser.close()

    if errors:
        print("\n!! 浏览器报错：")
        for e in errors:
            print("   ", e)
        return 1
    print("\nOK：v2 开单/进货/库存/报表/设置全流程通过")
    return 0


if __name__ == "__main__":
    sys.exit(main())
