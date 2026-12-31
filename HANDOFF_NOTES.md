# HANDOFF_NOTES.md — Tab Group Sweeper & Manager

## Current State (`v1.2.2`)
- **Status:** Public release candidate verified by Playwright MV3 E2E, `@axe-core/playwright` WCAG 2.2 Level AA, AXTree snapshot assertions, and zero-PII static security audit.
- **Views Supported:** Toolbar Popup (`Alt+Shift+G`), Chrome Side Panel, and Full-Tab Dashboard (`app.html?view=popup|sidepanel|tab`).
- **Platforms Supported (Optional Native Host):** Windows (`install-host.ps1`), macOS, and Linux (`install-host.sh`).
- **Verification Summary:**
  - **Security:** Hardened `manifest.json` CSP (`object-src 'none'; base-uri 'none'`), added `sender.id === chrome.runtime.id` message verification, enforced strict `http(s):` / `chrome://newtab/` scheme allowlists on URL open/restore (`javascript:`, `data:`, `file:` neutralized), and added `1 MB` frame limit + strict UUID/profile regex validation + `0o700` directory permissions in `native-host/`.
  - **Branding:** Unified RoseOS / Rose's Digital Workshop dark-obsidian (`#070b14` / `#111623`), high-contrast teal (`#2dd4bf` / `#5eead4`), neon yellow focus ring (`#ffe45e`), regenerated toolbar icons, `author`/`homepage_url` metadata, and branded attribution footer.
  - **Accessibility (WCAG 2.2 AA & Blueprint 02):** WAI-ARIA `tablist`/`tab` with `ArrowLeft`/`ArrowRight` roving focus, native `<dialog>` confirmation gate with focus restoration, `>= 4.5:1` contrast across all surfaces/buttons, `>= 24×24px` target minimums, skip link, `aria-busy`, `prefers-reduced-motion`, and `forced-colors` support.
  - **Automated Testing:** Real Chromium MV3 Playwright + `@axe-core/playwright` test suite in `tests/extension.spec.mjs`.

## Changelog
- **2026-12-30 (`v1.2.2`):** Completed pre-release Security, Branding, and WCAG 2.2 Level AA / AXTree audit fixes and added the automated Playwright + `@axe-core/playwright` MV3 extension test suite (`tests/extension.spec.mjs`).
- **2026-12-29 (`v1.2.1`):** Added macOS & Linux support, moved `nativeMessaging` to `optional_permissions`, added `PRIVACY.md`, and built `scripts/package-cws.mjs`.
- **2026-12-28 (`v1.2.0`):** Added MV3 Native Messaging LevelDB bridge (`Saved Bar (⊞)` live reader + USS Sync Tombstone Bulk Purge & Relaunch).
- **2026-12-27 (`v1.0.0`):** Initial Manifest V3 3-in-1 UI, Clean Delete, and Session Undo release.
