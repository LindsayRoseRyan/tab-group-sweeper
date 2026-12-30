# Privacy Policy — Tab Group Sweeper & Manager

**Last Updated:** December 29, 2026

**Tab Group Sweeper & Manager** is a local-only browser productivity extension. **We do not collect, transmit, store on external servers, sell, or share any personal data, browsing history, or telemetry.**

---

## 1. Data Handling & Zero External Transmission

- **100% On-Device Processing:** Every operation (listing open tab groups, searching tab titles/URLs, collapsing/expanding tab groups, ungrouping/closing tabs, and storing temporary Undo snapshots) happens exclusively on your local device.
- **Zero Network Requests:** The extension makes **no** HTTP, WebSocket, analytics, crash-reporting, or third-party API calls.
- **Local Storage Usage:**
  - `chrome.storage.local` stores only non-sensitive UI preferences (such as active tab view and `All Windows` vs. `This Window` filter toggle).
  - `chrome.storage.session` temporarily holds an in-memory Undo history of groups deleted during your current browser session so you can restore accidentally closed groups; Chrome automatically wipes `chrome.storage.session` when the browser closes.
- **Optional Local Native Messaging Companion (`com.roseos.tab_group_sweeper`):**
  - If you explicitly grant the optional `nativeMessaging` permission and install the open-source companion script from our GitHub repository, the extension communicates solely with that local script on your own computer over standard I/O (`stdio`) to read or clean up Chrome's local `Sync Data/LevelDB` Saved Tab Groups records and create local backups on your disk. No data ever leaves your machine.

---

## 2. Chrome Web Store Permission Justifications

*(Reference table aligned with Chrome Web Store Developer Dashboard "Privacy Practices" declarations)*

| Permission | Scope | Single-Purpose Justification |
| :--- | :--- | :--- |
| `tabGroups` | Required | Query open tab groups across windows, toggle collapsed state on the tab strip, and update group titles and colors when edited by the user. |
| `tabs` | Required | Read tab titles/URLs within groups for search and display, focus tabs on click, and execute clean group deletion (`chrome.tabs.ungroup` followed by `chrome.tabs.remove`) and Undo restoration. |
| `sidePanel` | Required | Allow the user to dock the Tab Group Sweeper interface inside Chrome's native Side Panel. |
| `storage` | Required | Persist UI filter preferences (`chrome.storage.local`) and hold temporary in-session Undo snapshots (`chrome.storage.session`). |
| `contextMenus` | Required | Add toolbar action right-click shortcuts (*Open in Side Panel*, *Open in Full Tab*, *Toggle Click-Sweep Mode*). |
| `favicon` | Required | Render cached browser favicons next to tab titles using Chrome's local `/_favicon/` extension protocol without making external network requests. |
| `alarms` | Required | Automatically disarm *Click-Sweep Mode* after 15 minutes of inactivity inside the ephemeral Manifest V3 service worker. |
| `nativeMessaging` | **Optional** | Requested at runtime **only** if the user chooses to connect the optional open-source local companion script (`com.roseos.tab_group_sweeper`) to view or bulk-purge closed Saved Tab Groups. |

---

## 3. Contact

Questions or issues regarding privacy or accessibility may be reported via the repository's GitHub Issues page.
