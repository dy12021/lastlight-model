"""Optional real browser regression; uses temporary Chromium storage only.

Run: python test/autosave-browser.py
Requires Playwright and installed Chromium/Chrome; no network or existing profile.
"""
import json
import os
import time
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
KEY = "lastlight.story.v1"


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def wait(page, expression, *, arg=None, timeout=8):
    # The portable HTML uses a deliberately strict CSP. Poll via CDP's
    # direct evaluation rather than wait_for_function's internal eval().
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if page.evaluate(expression, arg):
            return
        page.wait_for_timeout(20)
    raise AssertionError("condition timed out: " + expression + " notices=" + str(page.locator("#notices").text_content()) + " key=" + str(page.evaluate("Object.keys(localStorage)")))


def stored(page):
    return page.evaluate("(key)=>JSON.parse(localStorage.getItem(key))", KEY)


def node(value, name):
    return dict(value["kernel"]["nodes"]).get(name)


def write_command(name, value):
    return "write " + json.dumps({"path": name, "content": value})


def begin(page, source):
    page.locator("#input").fill(source)
    page.locator("#input").press("Enter")


def finished(page):
    wait(page, "!document.getElementById('run').disabled")


def play(page, source):
    begin(page, source)
    finished(page)


def load(page, url):
    page.goto(url)
    wait(page, "(key)=>!!localStorage.getItem(key)", arg=KEY)
    wait(page, "!!document.querySelector('.tool-insert')")


def conflicted(page):
    wait(page, "!!document.getElementById('save-conflict').textContent")


def export(page, destination):
    page.locator("#save-toggle").click()
    with page.expect_download() as result:
        page.locator("#save-export").click()
    result.value.save_as(destination)
    page.locator("#save-close").click()
    return json.loads(destination.read_text("utf-8"))["payload"]


def import_save(page, source):
    page.locator("#save-toggle").click()
    page.locator("#save-file").set_input_files(source)
    wait(page, "!document.getElementById('save-apply').disabled")
    page.locator("#save-apply").click()


def sequential(browser, url, directory):
    ctx = browser.new_context(accept_downloads=True)
    try:
        a, b = ctx.new_page(), ctx.new_page()
        load(a, url)
        load(b, url)
        assert not a.locator("#save-conflict").text_content()
        assert not b.locator("#save-conflict").text_content()
        initial = export(b, directory / "initial.json")
        play(a, write_command("/tmp/a-marker", "A"))
        conflicted(b)
        play(b, write_command("/tmp/b-marker", "B"))
        assert node(stored(a), "/tmp/a-marker")["content"] == "A"
        assert node(stored(a), "/tmp/b-marker") is None
        # Interface-only commands do not clear the durable conflict banner.
        play(b, "/clear")
        conflicted(b)
        play(b, "/new confirm")
        play(b, "/reset confirm")
        assert node(stored(a), "/tmp/a-marker")["content"] == "A"
        import_save(b, directory / "initial.json")
        wait(b, "document.getElementById('save-feedback').textContent.includes('导入未完成')")
        assert node(stored(a), "/tmp/a-marker")["content"] == "A"
        b.locator("#save-close").click()
        assert node(export(b, directory / "stale.json"), "/tmp/a-marker") is None
        load(b, url)
        assert not b.locator("#save-conflict").text_content()
        play(b, write_command("/tmp/reloaded-marker", "fresh"))
        assert node(stored(b), "/tmp/a-marker")["content"] == "A"
        assert node(stored(b), "/tmp/reloaded-marker")["content"] == "fresh"
        import_save(b, directory / "initial.json")
        wait(b, "!document.getElementById('save-dialog').open")
        assert node(stored(b), "/tmp/a-marker") is None
        assert stored(b)["turn"] == initial["turn"]
        play(b, write_command("/tmp/reset-marker", "before reset"))
        assert node(stored(b), "/tmp/reset-marker")
        play(b, "/reset confirm")
        assert node(stored(b), "/tmp/reset-marker") is None
        print("PASS sequential stale submit/reset/restart/import blocked; export/reload and live import/reset work", flush=True)
    finally:
        ctx.close()


def simultaneous(browser, url, directory):
    ctx = browser.new_context(accept_downloads=True)
    try:
        a, b = ctx.new_page(), ctx.new_page()
        load(a, url)
        load(b, url)
        assert a.evaluate("!!navigator.locks && typeof navigator.locks.request === 'function'")
        # Hold the actual browser lock until both UI submissions have changed
        # their independent in-memory worlds and queued their save transactions.
        a.evaluate("""(key) => {
            window.__lockHeld = false;
            navigator.locks.request(key + ':autosave', () => new Promise((resolve) => {
                window.__releaseSaveLock = resolve;
                window.__lockHeld = true;
            }));
        }""", KEY)
        wait(a, "window.__lockHeld")
        begin(a, write_command("/tmp/race-a", "A"))
        begin(b, write_command("/tmp/race-b", "B"))
        for page in (a, b):
            wait(page, "document.getElementById('run').disabled")
        a.evaluate("window.__releaseSaveLock()")
        for page in (a, b):
            finished(page)
        saved = stored(a)
        a_won = bool(node(saved, "/tmp/race-a"))
        b_won = bool(node(saved, "/tmp/race-b"))
        assert a_won != b_won, "Exactly one shared branch should commit"
        loser, name = (b, "/tmp/race-b") if a_won else (a, "/tmp/race-a")
        conflicted(loser)
        # In-flight progress isn't discarded: export the non-committed branch.
        branch = export(loser, directory / "losing-branch.json")
        assert node(branch, name) is not None
        print("PASS simultaneous real Web Locks: one shared writer, losing in-memory branch exportable", flush=True)
    finally:
        ctx.close()


def raw_world(page):
    return page.evaluate("(key)=>localStorage.getItem(key)", KEY)


def input_state(page):
    return page.locator("#input").evaluate("(el)=>[el.value,el.selectionStart,el.selectionEnd]")


def draft(browser, url, directory):
    ctx = browser.new_context(accept_downloads=True)
    try:
        a = ctx.new_page()
        load(a, url)
        before = raw_world(a)
        a.locator("#input").fill("draft before reload")
        a.locator("#input").evaluate("(el)=>el.setSelectionRange(4,4)")
        load(a,url)
        assert input_state(a) == ["draft before reload",4,4]
        assert raw_world(a) == before
        assert "draft" not in export(a,directory / "draft-export.json")
        assert "draft" not in stored(a)
        print("PASS input reload; no shared or exported drafts",flush=True)

        # Tool template insertion preserves both the template caret and old draft/caret.
        old = "old unsent command"
        a.locator("#input").fill(old)
        a.locator("#input").evaluate("(el)=>el.setSelectionRange(4,4)")
        if not a.locator("#tool-panel").is_visible():
            a.locator("#tools-toggle").click()
        a.locator(".tool-insert").first.click()
        template = input_state(a)
        assert template[0] != old
        load(a,url)
        assert input_state(a) == template
        assert a.locator("#restore-draft").is_visible()
        a.locator("#restore-draft").click()
        assert input_state(a) == [old,4,4]
        assert not a.locator("#restore-draft").is_visible()
        assert raw_world(a) == before
        print("PASS template + displaced unsent text and both carets survive reload",flush=True)

        # Keyboard autocomplete changes the DOM programmatically, not via input.
        a.locator("#input").fill("memory_s")
        a.locator("#input").press("Tab")
        shortcut = input_state(a)
        assert shortcut[0] != "memory_s", shortcut
        load(a,url)
        assert input_state(a) == shortcut
        assert raw_world(a) == before
        print("PASS keyboard completion and caret survive reload",flush=True)

        # A stale tab can type but cannot write or reattach its unsubmitted
        # draft to another tab's world even after pagehide/reload.
        b = ctx.new_page()
        load(b,url)
        assert input_state(b)[0] == ""
        a.locator("#input").fill("A unsent before B")
        play(b,write_command("/tmp/b-new-world","B"))
        conflicted(a)
        latest = raw_world(b)
        a.locator("#input").fill("A unsent after B")
        assert raw_world(b) == latest
        load(a,url)
        assert input_state(a)[0] == ""
        assert node(stored(a),"/tmp/b-new-world")["content"] == "B"
        assert raw_world(b) == latest
        print("PASS stale tab drafts cannot save over newer world or reappear after reload",flush=True)
    finally:
        ctx.close()


def main():
    server = ThreadingHTTPServer(("127.0.0.1", 0), partial(QuietHandler, directory=str(ROOT)))
    Thread(target=server.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{server.server_port}"
    chrome = os.environ.get("CHROME_PATH")
    if not chrome:
        installed = Path(r"C:\Program Files\Google\Chrome\Application\chrome.exe")
        chrome = str(installed) if installed.exists() else None
    try:
        with sync_playwright() as p, TemporaryDirectory() as folder:
            browser = p.chromium.launch(
                executable_path=chrome, headless=True,
                args=["--disable-gpu", "--no-first-run", "--disable-background-networking"],
            )
            try:
                directory = Path(folder)
                sequential(browser, url, directory)
                simultaneous(browser, url, directory)
                draft(browser, url, directory)
                # Actual portable file: same pathname, new private context.
                portable = (ROOT / "dist/index.html").as_uri()
                sequential(browser, portable, directory)
                simultaneous(browser, portable, directory)
                draft(browser, portable, directory)
                print("PASS real browser src and portable HTML",flush=True)
            finally:
                browser.close()
    finally:
        server.shutdown()
        server.server_close()


if __name__ == "__main__":
    main()
