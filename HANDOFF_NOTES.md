# HANDOFF_NOTES.md — Tab Group Sweeper & Manager

## Current State (`v1.2.1`)
- **Status:** Ready for public GitHub hosting and Chrome Web Store `.zip` submission (`dist/tab-group-sweeper-v1.2.1-cws.zip`).
- **Views Supported:** Toolbar Popup (`Alt+Shift+G`), Chrome Side Panel, and Full-Tab Dashboard (`app.html?view=popup|sidepanel|tab`).
- **Platforms Supported (Optional Native Host):** Windows (`install-host.ps1`), macOS, and Linux (`install-host.sh`).
- **Architecture Summary:**
  - **Pure Browser Mode:** Multi-window search, collapse/expand strip controls, inline rename & 9-color picker, `ungroup -> 80ms settle -> remove` ghost-free deletion, 40-group `chrome.storage.session` Undo/Restore drawer, and `⚡ Click-Sweep` fallback mode.
  - **Optional Native Messaging Companion (`optional_permissions: ["nativeMessaging"]`):** Non-locking live snapshot reader for Chrome's `Sync Data/LevelDB` (`SavedTabGroupSpecifics` protobuf wire decoder) + detached offline purge worker writing timestamped backups and Chromium USS `sync_pb::EntityMetadata` (`is_deleted=1`, `sequence_number = acked + 1`) sync tombstones.
  - **Chrome Web Store Packaging:** `PRIVACY.md` (single-purpose disclosure + permission justifications) and `scripts/package-cws.mjs` (POSIX forward-slash `.zip` packager + zero-PII linter).

## Changelog
- **2026-12-29 (`v1.2.1`):** Added macOS & Linux support (`leveldb-store.js`, `purge-worker.js`, `install-host.sh`), moved `nativeMessaging` to `optional_permissions` with runtime user-gesture consent prompt, removed machine-specific paths from UI hints, added `PRIVACY.md`, and added `scripts/package-cws.mjs` POSIX CWS `.zip` bundler.
- **2026-12-28 (`v1.2.0`):** Added MV3 Native Messaging LevelDB bridge (`Saved Bar (⊞)` live reader + USS Sync Tombstone Bulk Purge & Relaunch).
- **2026-12-28 (`v1.1.0`):** Added `⚡ Click-Sweep` Mode, transactional MV3 service worker, and per-group Restore drawer.
- **2026-12-27 (`v1.0.0`):** Initial Manifest V3 3-in-1 UI, Clean Delete, and Session Undo release.
