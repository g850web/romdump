"""画面を Chrome で通して確かめる。リポジトリの一番上のフォルダで、npm run build のあとに実行する：

    uv run --no-project --with playwright python tests/e2e_test.py

docs/ を手元のサーバーで配り、?test で開く（ポートの代わりに、書いたものを覚え、受けたことにする文字を渡せる）。
乱数で作った ROM を、おまかせの補助プログラムが送る形で渡し、できた ROM ファイル、ブラウザーに残したものの読み直し、
消す前の予備のファイル（保存をやめたら消さない）と、それを読み込んで戻すことを確かめる。外へは何も送らない。
"""

import random
import threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
PAGES, TAG, PAGE = 5, 0x0FFC, 0x4000  # PC-E200: 5 頁、16KB ずつ、頁の番号は 0FFCh から


def record(address, data, kind=0):
    body = bytes([len(data), address >> 8 & 0xFF, address & 0xFF, kind]) + data
    return ":" + body.hex().upper() + f"{-sum(body) & 0xFF:02X}\r\n"


def intel_hex(address, data):
    return "".join(record(address + i, data[i:i + 16]) for i in range(0, len(data), 16)) + ":00000001FF\r\n"


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


def check(ok, message):
    if not ok:
        raise AssertionError(message)
    print("ok:", message)


def main():
    rng = random.Random(850)
    rom = bytes(rng.randrange(256) for _ in range(PAGES * PAGE))
    base = bytes(rng.randrange(256) for _ in range(64))
    feed = "#ROMDUMP " + " ".join(f"{p:02X}" for p in range(PAGES)) + "\r\n"
    for p in range(PAGES):
        feed += intel_hex(TAG, bytes([0x52, p, 0xC0, p ^ 0xC0 ^ 0x5A]) + rom[p * PAGE:(p + 1) * PAGE])
    feed += intel_hex(0, base) + "\x1a"

    server = ThreadingHTTPServer(("127.0.0.1", 0), partial(Quiet, directory=str(ROOT / "docs")))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{server.server_address[1]}/?test"
    out = Path(__file__).resolve().parent.parent / "out"
    out.mkdir(exist_ok=True)

    with sync_playwright() as play:
        browser = play.chromium.launch(channel="chrome", headless=True)
        page = browser.new_context(locale="ja-JP", accept_downloads=True).new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(url)
        page.select_option("#model", label="PC-E200")
        page.select_option("#baud", label="9600")
        page.wait_for_function("document.getElementById('units').rows.length === 6")
        page.evaluate("g850test.connect()")
        check("補助プログラムを送る" in page.inner_text("#next"), "接続すると次の操作が出る")

        page.click("#sendHelper")
        page.click("dialog button:has-text('OK')")
        page.wait_for_function("g850test.log().includes('INFO:0100-')", timeout=60000)
        written = bytes(page.evaluate("g850test.written"))
        check(written.startswith(b":") and written.endswith(b":00000001FF\r\n"), "補助プログラムを Intel HEX で送る（PC-E200 には 1Ah を送らない）")
        check(f"G100 ↵" in page.inner_text("#next"), "送ったあとは G100 を打つよう出る")

        for i in range(0, len(feed), 997):
            page.evaluate("t => g850test.feed(t)", feed[i:i + 997])
        page.wait_for_function("g850test.next().includes('すべてそろいました')")
        check(page.locator("#units .badge.once").count() == 6, "5 頁と base を受け取った")

        page.click("#buildRom")
        with page.expect_download() as info:
            page.click("dialog button:has-text('はい')")
        path = out / "e2e.rom"
        info.value.save_as(path)
        check(info.value.suggested_filename == "PC-E200.ROM" and path.read_bytes() == base + rom, "ROM ファイルは base と頁を並べたもの")
        page.click("dialog button:has-text('OK')")

        page.reload()
        page.wait_for_function("g850test.log().includes('読み直しました')")
        check("前に受け取った 6 個を読み直しました" in page.evaluate("g850test.log()"), "開き直すとブラウザーに残したものを読み直す")
        check(page.locator("#units .badge.once").count() == 6, "読み直したものが表に出る")

        # 保存のダイアログの代わり：1 回目はキャンセル、2 回目は書いた中身を覚える。
        page.evaluate("""() => {
            let calls = 0;
            window.saved = undefined;
            window.showSaveFilePicker = async () => {
                if (calls++ === 0) throw new DOMException('cancelled', 'AbortError');
                return { createWritable: async () => ({ write: async t => { window.saved = t; }, close: async () => undefined }) };
            };
        }""")
        page.click("#clear")
        page.click("dialog button:has-text('消す')")
        page.wait_for_function("g850test.log().includes('消すのをやめました')")
        check(page.locator("#units .badge.once").count() == 6, "予備のファイルの保存をキャンセルすると消さない")
        page.click("#clear")
        page.click("dialog button:has-text('消す')")
        page.wait_for_function("document.querySelectorAll('#units .badge.missing').length === 6")
        backup = out / "e2e-received.txt"
        backup.write_text(page.evaluate("window.saved"), encoding="latin-1", newline="")
        check(True, "予備のファイルを保存してから消し、まだの状態に戻る")

        page.set_input_files("#importFile", str(backup))
        page.wait_for_function("document.querySelectorAll('#units .badge.once').length === 6")
        check(True, "予備のファイルを読み込むと元に戻る")

        # 読み直しの途中で機種を戻しても、あとの機種が開く。
        page.evaluate("""() => {
            const box = document.querySelector('#model');
            const e200 = box.selectedIndex;
            box.selectedIndex = [...box.options].findIndex(o => o.text.includes('G850V'));
            box.dispatchEvent(new Event('change'));
            box.selectedIndex = e200;
            box.dispatchEvent(new Event('change'));
        }""")
        page.wait_for_function("g850test.log().trim().split('\\n').at(-1).includes('PC-E200（5 頁）を開きました')")
        check(page.locator("#units .badge.once").count() == 6, "読み直しの途中で機種を変えても、あとの機種が開く")

        # g800 の形のばらばらの ROM（base.txt と rom00.txt〜rom04.txt）をまとめる。
        split = [{"name": "base.txt", "mimeType": "text/plain", "buffer": intel_hex(0, base).encode()}]
        split += [{"name": f"rom{p:02x}.txt", "mimeType": "text/plain", "buffer": intel_hex(0x1000, rom[p * PAGE:(p + 1) * PAGE]).encode()} for p in range(PAGES)]
        with page.expect_download() as info:
            page.set_input_files("#joinFiles", files=split)
        path = out / "e2e-joined.rom"
        info.value.save_as(path)
        page.click("dialog button:has-text('OK')")
        check(info.value.suggested_filename == "joined.rom" and path.read_bytes() == base + rom, "ばらばらの ROM をまとめると base と頁を並べたものになる")

        page.click("#en")
        check("Press [Connect]" in page.inner_text("#next") and "Make the ROM file" in page.inner_text("#buildRom"), "英語に切り替わる")
        check(not errors, f"ページのエラーがない {errors}")
        browser.close()
    server.shutdown()


if __name__ == "__main__":
    main()
