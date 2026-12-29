"""Real headless Chromium Playwright E2E regression suite for PRISON360.

Runs against the live production frontend (default http://127.0.0.1:3000) across
desktop (1440x900), tablet (768x1024), and mobile (390x844) viewports.
Captures screenshots in docs/qa_screenshots/ and verifies zero console errors,
zero 5xx network errors, zero horizontal overflow, auth redirects, and direct booth call.

Optional authenticated flow: pass QA_E2E_EMAIL & QA_E2E_PASSWORD via environment variables
(never hardcoded in source).
"""

from __future__ import annotations

import os
from pathlib import Path

from playwright.sync_api import sync_playwright

BASE_URL = os.getenv("QA_FRONTEND_URL", "http://127.0.0.1:3000").rstrip("/")
SHOT_DIR = Path(__file__).resolve().parents[2] / "docs" / "qa_screenshots"


def _run() -> int:
    SHOT_DIR.mkdir(parents=True, exist_ok=True)
    console_errors: list[str] = []
    page_errors: list[str] = []
    server_5xx: list[str] = []
    checks: list[tuple[str, bool, str]] = []

    def record(name: str, ok: bool, detail: str = "") -> None:
        checks.append((name, ok, detail))
        status = "PASS" if ok else "FAIL"
        print(f"[{status}] {name}" + (f" — {detail}" if detail else ""))

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        for vp_name, vp in [("desktop", {"width": 1440, "height": 900}), ("tablet", {"width": 768, "height": 1024}), ("mobile", {"width": 390, "height": 844})]:
            ctx = browser.new_context(viewport=vp)
            page = ctx.new_page()
            page.on("console", lambda m: console_errors.append(f"{vp_name}: {m.text}") if m.type == "error" and "Failed to load resource" not in m.text else None)
            page.on("pageerror", lambda e: page_errors.append(f"{vp_name}: {e}"))
            page.on("response", lambda r: server_5xx.append(f"{vp_name}: {r.status} {r.url}") if r.status >= 500 else None)

            # 1. Login page rendering + overflow check
            page.goto(f"{BASE_URL}/login", wait_until="networkidle", timeout=20000)
            body_text = page.inner_text("body")
            overflow = page.evaluate("document.documentElement.scrollWidth > window.innerWidth + 1")
            record(f"{vp_name}: /login loads & no overflow", "PRISON360" in body_text and not overflow, f"overflow={overflow}")
            page.screenshot(path=str(SHOT_DIR / f"login_{vp_name}.png"), full_page=True)

            # 2. Direct booth call page (must NOT redirect to /login)
            page.goto(f"{BASE_URL}/call/test-id?role=prisoner&token=qa-token", wait_until="networkidle", timeout=20000)
            call_text = page.inner_text("body")
            call_overflow = page.evaluate("document.documentElement.scrollWidth > window.innerWidth + 1")
            record(
                f"{vp_name}: /call booth direct (no login)",
                "/call/" in page.url and "Join Live Call" in call_text and not call_overflow,
                f"url={page.url} overflow={call_overflow}",
            )
            page.screenshot(path=str(SHOT_DIR / f"booth_call_{vp_name}.png"), full_page=True)

            if vp_name == "desktop":
                # 3. Unauthenticated redirect protection on sensitive pages
                for route in ["/recordings", "/visits", "/alerts", "/admin", "/constable"]:
                    page.goto(f"{BASE_URL}{route}", wait_until="networkidle", timeout=20000)
                    record(f"desktop: unauth {route} redirects to /login", "/login" in page.url, f"landed={page.url}")

                # 4. Login form invalid submission displays error cleanly (no crash)
                page.goto(f"{BASE_URL}/login", wait_until="networkidle", timeout=20000)
                pw_input = page.locator("input[type='password']").first
                email_input = page.locator("input[type='email'], input[name='email']").first
                email_input.fill("invalid@example.org")
                pw_input.fill("WrongPass#999")
                page.locator("button[type='submit']").first.click()
                page.wait_for_timeout(1200)
                after_err = page.inner_text("body")
                record(
                    "desktop: invalid login shows error cleanly",
                    "/login" in page.url and ("Invalid" in after_err or "failed" in after_err.lower() or "Too many" in after_err),
                )

                # Optional authenticated walkthrough when QA env credentials provided
                qa_email = os.getenv("QA_E2E_EMAIL")
                qa_pwd = os.getenv("QA_E2E_PASSWORD")
                if qa_email and qa_pwd:
                    email_input.fill(qa_email)
                    pw_input.fill(qa_pwd)
                    page.locator("button[type='submit']").first.click()
                    page.wait_for_timeout(2000)
                    record("desktop: authenticated login redirects", "/login" not in page.url, f"landed={page.url}")
                    for r in ["/", "/recordings", "/visits", "/visits/allot", "/alerts", "/incidents", "/reports/handover"]:
                        page.goto(f"{BASE_URL}{r}", wait_until="networkidle", timeout=20000)
                        has_err = page.evaluate("document.body.innerText.includes('__next_error__')")
                        record(f"desktop: auth route {r}", not has_err)
                        if r in ("/", "/recordings", "/visits"):
                            page.screenshot(path=str(SHOT_DIR / f"auth_{r.strip('/') or 'home'}.png"), full_page=True)

            ctx.close()
        browser.close()

    record("zero JS page errors", len(page_errors) == 0, f"count={len(page_errors)}")
    record("zero console errors", len(console_errors) == 0, f"count={len(console_errors)}")
    record("zero HTTP 5xx responses", len(server_5xx) == 0, f"count={len(server_5xx)}")

    failed = [c for c in checks if not c[1]]
    print(f"\nPLAYWRIGHT_SUMMARY: {len(checks) - len(failed)}/{len(checks)} passed | {len(failed)} failed")
    if page_errors:
        print("PAGE_ERRORS:", page_errors)
    if console_errors:
        print("CONSOLE_ERRORS:", console_errors)
    if server_5xx:
        print("SERVER_5XX:", server_5xx)
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(_run())
