# AGENTS.md — Tab Group Sweeper & Manager

## Overview
Zero-build Manifest V3 Chrome extension + optional cross-platform Native Messaging LevelDB companion (`com.roseos.tab_group_sweeper`) for browsing, searching, focusing, ungrouping, and cleanly deleting Chrome tab groups across windows.

## Engineering Guardrails
1. **Zero-Build MV3 Root & Clean CWS Packaging:** Keep `manifest.json` at the repository root so `Load unpacked` works immediately after cloning, and use `node scripts/package-cws.mjs` to produce a POSIX root-level `.zip` excluding `native-host/`, `.git/`, `scripts/`, and dev markdown.
2. **Ghost-Free Clean Delete Contract:** Always call `chrome.tabs.ungroup(tabIds)` followed by an `80ms` settle pause *before* `chrome.tabs.remove(tabIds)` when deleting open tab groups, after snapshotting metadata + URLs to `chrome.storage.session`.
3. **Least-Privilege & Zero Network:** Keep `"nativeMessaging"` in `"optional_permissions"`, never request `<all_urls>` or `history`, and make zero external network requests.
4. **Zero-PII Public Repository Hygiene:** Keep zero hardcoded user paths, IPs, emails, or machine-generated launcher manifests (`host.cmd`, `host.sh`, `com.roseos.tab_group_sweeper.json`) in tracked files, and maintain WCAG 2.2 Level AA compliance (`ACCESSIBILITY.md`).

## Verification Commands
```bash
node --check app.js
node --check background.js
node --check native-host/host.js
node --check native-host/leveldb-store.js
node --check native-host/purge-worker.js
node scripts/package-cws.mjs
```
