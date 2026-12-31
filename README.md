# Tab Group Sweeper & Manager

A zero-build **Manifest V3** Chrome extension (with an optional cross-platform **Native Messaging LevelDB Companion**) by **Rose ([Lindsay Rose Ryan](https://lindsayroseryan.com))** to browse, search, focus, ungroup, and **cleanly delete** both open and closed Saved Tab Groups without leaving ghost entries.

---

## Why Pure Browser Extensions Hit a Wall (and How This Solves It)

Chrome maintains two separate tab-group stores:
1. **Open Tab Groups** (currently on a window's tab strip) — exposed to extensions via `chrome.tabGroups`.
2. **Closed "Saved Tab Groups" (`⊞` bookmarks bar)** — stored inside Chrome's local `Sync Data/LevelDB` (`SavedTabGroupModel`) with **no** WebExtension API to list or bulk-delete them without opening each group one by one.

**Tab Group Sweeper** works out-of-the-box as a pure browser extension, and unlocks offline Saved Tab Groups bulk cleanup when paired with its open-source Native Messaging host:

```mermaid
flowchart LR
    UI["Extension UI\nSaved Bar (⊞) | Open Strip"] <-->|sendMessage| SW["MV3 Service Worker\nbackground.js"]
    SW <-->|Optional 4-Byte UInt32LE Stdio\nsendNativeMessage| NH["Local Native Host\nnative-host/host.js"]
    NH -->|Live Non-Locking Snapshot Copy| LDB[("Chrome Sync Data\nLevelDB (saved_tab_group-*)")]
    NH -->|Detached Purge Worker| PW["Backup -> Graceful Close ->\nUSS Sync Tombstones -> Relaunch"]
```

- **`Open on Strip` Mode (Works Immediately — No Native Host Needed)**:
  - Browse, search (`/` to focus), collapse/expand, rename/recolor, or bulk-delete open groups across all browser windows.
  - Uses ghost-free **`ungroup` → `80ms settle` → `remove`** clean deletion so Chrome dissolves groups cleanly instead of leaving orphaned Saved Tab Groups, backed by a 40-group session **Undo / Restore** drawer and **`⚡ Click-Sweep`** mode.
- **`Saved Bar (⊞)` Mode (Optional Power-User Native Companion — Windows, macOS, Linux)**:
  - Reads a non-locking snapshot of `Sync Data/LevelDB` **live while Chrome is running**, displaying every closed Saved Tab Group and all its saved URLs with **`Untitled`** / **`≤1 Tab`** quick-selects, **Copy as Markdown**, **1-click Open in Chrome**, and **Backup, Purge & Relaunch** (writes official Chromium `sync_pb::EntityMetadata` deletion tombstones so Google Cloud Sync propagates deletions cleanly).

---

## Quick Start

### 1. Install the Extension (Load Unpacked or Chrome Web Store)
1. Open `chrome://extensions` in Chrome and enable **Developer mode**.
2. Click **Load unpacked** and select this repository root folder (where `manifest.json` lives).

### 2. *(Optional)* Enable the Local Native Messaging Companion
1. Open the extension → click the **`Saved Bar (⊞)`** tab → click **Enable Native Messaging Permission** to grant the optional `nativeMessaging` permission, and note your 32-character Extension ID.
2. Register the local host (no Admin/sudo required):

**Windows (PowerShell):**
```powershell
cd native-host
npm install
powershell -ExecutionPolicy Bypass -File .\install-host.ps1 -ExtensionId <your-32-char-extension-id>
```

**macOS & Linux (Bash/Zsh):**
```bash
cd native-host
npm install
./install-host.sh <your-32-char-extension-id>
```

---

## Automated Verification & CWS Packaging

### Playwright MV3 E2E, Security & WCAG 2.2 AA (`axe-core`) Suite
Loads the real unpacked Manifest V3 extension inside Chromium, exercises real `chrome.tabGroups` mutations and session Undo, verifies native `<dialog>` focus trapping & restoration, validates URL/UUID security bounds, and runs `@axe-core/playwright` (`wcag22aa`) + Accessibility Tree (`toMatchAriaSnapshot`) checks:

```bash
cd tests
npm install
npx playwright install chromium
npm test
```

### Chrome Web Store Release `.zip`
Builds a clean, POSIX-compliant Chrome Web Store upload archive (with `manifest.json` at the `.zip` root and `native-host/`, `tests/`, `.git/`, and dev docs excluded):

```bash
node scripts/package-cws.mjs
```

Outputs `dist/tab-group-sweeper-v1.2.2-cws.zip`. See [`PRIVACY.md`](./PRIVACY.md) and [`ACCESSIBILITY.md`](./ACCESSIBILITY.md).

---

## Engineering & Security Standards Demonstrated

| Practice | Implementation in This Repo |
| :--- | :--- |
| **Optional Native Messaging (`optional_permissions`)** | Keeps `"nativeMessaging"` in `optional_permissions` so standard installs stay minimal and warning-free, requesting runtime consent via `chrome.permissions.request` only when the user enables the `Saved Bar (⊞)` companion. |
| **Defense-in-Depth Security** | Explicit MV3 CSP (`script-src 'self'; object-src 'none'; base-uri 'none'`), `sender.id === chrome.runtime.id` verification, HTTP(S) URL scheme allowlisting on tab restore/open, and strict UUID + profile regex + `1 MB` frame bounds in `native-host/host.js`. |
| **AXTree-First WCAG 2.2 Level AA UI** | WAI-ARIA `tablist`/`tab` roving keyboard navigation, native `<dialog>` confirmation modal with focus restoration, `>= 4.5:1` dark-obsidian & teal contrast, `>= 24×24px` target sizes, `prefers-reduced-motion`, and `forced-colors` support. |
| **Ephemeral Service Worker Resilience** | [`background.js`](./background.js) persists active state and 40-group Undo snapshots in `chrome.storage.session` and uses `chrome.alarms` for 15-minute idle auto-disarm. |

## License

MIT — see [`LICENSE`](./LICENSE).
