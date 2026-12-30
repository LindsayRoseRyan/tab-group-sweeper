// Tab Group Sweeper & Manager (v1.2.0)
// Unified UI for BOTH:
// 1. "Saved Bar (⊞)" — All closed & synced Saved Tab Groups read live via MV3 Native Messaging (`Sync Data\LevelDB`)
// 2. "Open on Strip" — Live in-session tab groups via `chrome.tabGroups`

const CHROME_GROUP_COLORS = {
  grey: "#9aa0a6",
  blue: "#8ab4f8",
  red: "#f28b82",
  yellow: "#fdd663",
  green: "#81c995",
  pink: "#ff8bcb",
  purple: "#c58af9",
  cyan: "#78d9ec",
  orange: "#fcad70"
};

const FALLBACK_ICON_DATA_URI =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#94a3b8" stroke-width="2"><circle cx="12" cy="12" r="9"/><line x1="3" y1="12" x2="21" y2="12"/><path d="M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>'
  );

const PREFS_STORAGE_KEY = "uiPreferences";

const state = {
  viewMode: "popup",
  activeSource: "saved", // "saved" | "open"
  currentWindowId: null,
  extensionId: chrome.runtime.id,
  scope: "all",
  showUngrouped: false,
  showHistoryDrawer: false,
  searchQuery: "",

  // Open strip state
  openGroups: [],
  ungroupedByWindow: new Map(),
  windowOrder: [],
  selectedOpenIds: new Set(),
  expandedOpenIds: new Set(),
  editingGroupId: null,
  sweepState: { active: false, protectedGroupIds: [], sweptCount: 0 },
  deletedHistory: [],

  // Saved Bar (Native Messaging LevelDB) state
  nativeConnected: false,
  nativePermMissing: false,
  nativeLoading: true,
  hasExplicitSourcePref: false,
  nativeError: null,
  selectedProfile: "Default",
  profiles: [],
  savedGroups: [],
  orphanTabCount: 0,
  selectedSavedGuids: new Set(),
  expandedSavedGuids: new Set(),
  pendingPurgeGuids: null, // Array of GUIDs awaiting Confirm Purge

  toastTimer: null,
  isMutating: false
};

const els = {
  summaryStats: document.getElementById("summaryStats"),
  btnSweepToggle: document.getElementById("btnSweepToggle"),
  sweepBtnLabel: document.getElementById("sweepBtnLabel"),
  btnHistoryToggle: document.getElementById("btnHistoryToggle"),
  historyBtnLabel: document.getElementById("historyBtnLabel"),
  btnOpenSidePanel: document.getElementById("btnOpenSidePanel"),
  btnOpenTab: document.getElementById("btnOpenTab"),

  btnTabSaved: document.getElementById("btnTabSaved"),
  btnTabOpen: document.getElementById("btnTabOpen"),
  badgeSavedCount: document.getElementById("badgeSavedCount"),
  badgeOpenCount: document.getElementById("badgeOpenCount"),

  sweepBanner: document.getElementById("sweepBanner"),
  sweepBannerTitle: document.getElementById("sweepBannerTitle"),
  sweepProtectedBadge: document.getElementById("sweepProtectedBadge"),
  btnStopSweep: document.getElementById("btnStopSweep"),

  purgeConfirmBanner: document.getElementById("purgeConfirmBanner"),
  purgeConfirmDesc: document.getElementById("purgeConfirmDesc"),
  chkCleanOrphans: document.getElementById("chkCleanOrphans"),
  orphanCheckLabel: document.getElementById("orphanCheckLabel"),
  btnCancelPurge: document.getElementById("btnCancelPurge"),
  btnConfirmPurge: document.getElementById("btnConfirmPurge"),

  historyDrawer: document.getElementById("historyDrawer"),
  historyTitle: document.getElementById("historyTitle"),
  historyList: document.getElementById("historyList"),
  btnUndoLatest: document.getElementById("btnUndoLatest"),
  btnClearHistory: document.getElementById("btnClearHistory"),
  btnCloseHistory: document.getElementById("btnCloseHistory"),

  searchInput: document.getElementById("searchInput"),
  btnClearSearch: document.getElementById("btnClearSearch"),

  openToolbarRow: document.getElementById("openToolbarRow"),
  btnScopeAll: document.getElementById("btnScopeAll"),
  btnScopeCurrent: document.getElementById("btnScopeCurrent"),
  btnToggleUngrouped: document.getElementById("btnToggleUngrouped"),
  btnCollapseAll: document.getElementById("btnCollapseAll"),
  btnExpandAll: document.getElementById("btnExpandAll"),

  savedToolbarRow: document.getElementById("savedToolbarRow"),
  nativeStatusBadge: document.getElementById("nativeStatusBadge"),
  profileSelect: document.getElementById("profileSelect"),
  btnRefreshSaved: document.getElementById("btnRefreshSaved"),

  bulkBar: document.getElementById("bulkBar"),
  chkSelectAll: document.getElementById("chkSelectAll"),
  bulkCountLabel: document.getElementById("bulkCountLabel"),
  openBulkActions: document.getElementById("openBulkActions"),
  savedBulkActions: document.getElementById("savedBulkActions"),
  btnSelectCollapsed: document.getElementById("btnSelectCollapsed"),
  btnBulkUngroup: document.getElementById("btnBulkUngroup"),
  btnBulkDelete: document.getElementById("btnBulkDelete"),

  btnSelectUntitled: document.getElementById("btnSelectUntitled"),
  btnSelectTiny: document.getElementById("btnSelectTiny"),
  btnCopySavedMd: document.getElementById("btnCopySavedMd"),
  btnBulkPurgeSaved: document.getElementById("btnBulkPurgeSaved"),

  groupsContainer: document.getElementById("groupsContainer"),
  emptyState: document.getElementById("emptyState"),
  emptyTitle: document.getElementById("emptyTitle"),
  emptyDesc: document.getElementById("emptyDesc"),
  nativeSetupCard: document.getElementById("nativeSetupCard"),
  nativeSetupHeading: document.getElementById("nativeSetupHeading"),
  nativeSetupText: document.getElementById("nativeSetupText"),
  nativeInstallCmd: document.getElementById("nativeInstallCmd"),
  btnGrantNativePerm: document.getElementById("btnGrantNativePerm"),
  btnCopyNativeCmd: document.getElementById("btnCopyNativeCmd"),

  toastBar: document.getElementById("toastBar"),
  toastMessage: document.getElementById("toastMessage"),
  btnToastUndo: document.getElementById("btnToastUndo"),
  btnToastDismiss: document.getElementById("btnToastDismiss")
};

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function getFaviconUrl(pageUrl, fallbackFavIconUrl) {
  if (pageUrl && /^https?:\/\//i.test(pageUrl)) {
    const u = new URL(chrome.runtime.getURL("/_favicon/"));
    u.searchParams.set("pageUrl", pageUrl);
    u.searchParams.set("size", "32");
    return u.toString();
  }
  if (fallbackFavIconUrl && /^https?:\/\/|^data:image\//i.test(fallbackFavIconUrl)) {
    return fallbackFavIconUrl;
  }
  return FALLBACK_ICON_DATA_URI;
}

function getDomainLabel(url) {
  if (!url) return "";
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "chrome:" || parsed.protocol === "chrome-extension:") {
      return parsed.protocol + "//" + parsed.hostname;
    }
    return parsed.hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

function formatRelativeAge(timestampMs) {
  if (!timestampMs) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - timestampMs) / 1000));
  if (diffSec < 60) return "just now";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return `${days}d ago`;
  const months = Math.floor(days / 30);
  return `${months}mo ago`;
}

function showToast(message, showUndo = false) {
  if (state.toastTimer) clearTimeout(state.toastTimer);
  els.toastMessage.textContent = message;
  els.btnToastUndo.classList.toggle("hidden", !showUndo);
  els.toastBar.classList.remove("hidden");
  state.toastTimer = setTimeout(() => {
    els.toastBar.classList.add("hidden");
  }, 8000);
}

async function loadPrefsAndSession() {
  try {
    const localData = await chrome.storage.local.get(PREFS_STORAGE_KEY);
    const prefs = localData[PREFS_STORAGE_KEY];
    if (prefs) {
      if (prefs.scope === "all" || prefs.scope === "current") state.scope = prefs.scope;
      if (typeof prefs.showUngrouped === "boolean") state.showUngrouped = prefs.showUngrouped;
      if (prefs.activeSource === "saved" || prefs.activeSource === "open") {
        state.activeSource = prefs.activeSource;
        state.hasExplicitSourcePref = true;
      }
      if (prefs.selectedProfile) state.selectedProfile = prefs.selectedProfile;
    }
  } catch (err) {
    console.warn("Prefs load warning:", err);
  }
  await syncSessionStatusFromBackground();
}

async function savePrefs() {
  try {
    await chrome.storage.local.set({
      [PREFS_STORAGE_KEY]: {
        scope: state.scope,
        showUngrouped: state.showUngrouped,
        activeSource: state.activeSource,
        selectedProfile: state.selectedProfile
      }
    });
  } catch (err) {
    console.warn("Failed saving prefs:", err);
  }
}

async function syncSessionStatusFromBackground() {
  try {
    const res = await chrome.runtime.sendMessage({ type: "GET_SESSION_STATUS" });
    if (res?.ok) {
      state.sweepState = res.sweepState || { active: false, protectedGroupIds: [], sweptCount: 0 };
      state.deletedHistory = Array.isArray(res.history) ? res.history : [];
      if (res.extensionId) state.extensionId = res.extensionId;
      if (!state.deletedHistory.length) state.showHistoryDrawer = false;
    }
  } catch (err) {
    console.warn("Background session sync warning:", err);
  }
}

async function refreshNativeSavedGroups() {
  state.nativeLoading = true;
  render();

  const res = await chrome.runtime.sendMessage({
    type: "NATIVE_LIST_SAVED_GROUPS",
    profile: state.selectedProfile
  });

  state.nativeLoading = false;
  if (res?.ok) {
    state.nativeConnected = true;
    state.nativePermMissing = false;
    state.nativeError = null;
    state.selectedProfile = res.profile || state.selectedProfile;
    state.profiles = Array.isArray(res.profiles) ? res.profiles : [];
    state.savedGroups = Array.isArray(res.groups) ? res.groups : [];
    state.orphanTabCount = Number(res.orphanTabCount || 0);

    const validGuids = new Set(state.savedGroups.map((g) => g.guid));
    for (const g of [...state.selectedSavedGuids]) {
      if (!validGuids.has(g)) state.selectedSavedGuids.delete(g);
    }
  } else {
    state.nativeConnected = false;
    state.nativePermMissing = Boolean(res?.permissionMissing);
    state.nativeError = res?.error || "Native host unavailable";
    if (res?.extensionId) state.extensionId = res.extensionId;
    if (!state.hasExplicitSourcePref && state.openGroups.length > 0) {
      state.activeSource = "open";
    }
  }

  render();
}

async function refreshOpenGroups() {
  if (state.isMutating) return;

  const [currentWin, allWindows, rawGroups, allTabs] = await Promise.all([
    chrome.windows.getCurrent(),
    chrome.windows.getAll({ windowTypes: ["normal"] }),
    chrome.tabGroups.query({}),
    chrome.tabs.query({})
  ]);

  state.currentWindowId = currentWin?.id ?? null;

  const winIds = allWindows.map((w) => w.id);
  winIds.sort((a, b) => {
    if (a === state.currentWindowId) return -1;
    if (b === state.currentWindowId) return 1;
    return a - b;
  });
  state.windowOrder = winIds;

  const tabsByGroup = new Map();
  const ungroupedByWin = new Map();

  for (const tab of allTabs) {
    if (tab.groupId && tab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE) {
      if (!tabsByGroup.has(tab.groupId)) tabsByGroup.set(tab.groupId, []);
      tabsByGroup.get(tab.groupId).push(tab);
    } else {
      if (!ungroupedByWin.has(tab.windowId)) ungroupedByWin.set(tab.windowId, []);
      ungroupedByWin.get(tab.windowId).push(tab);
    }
  }

  for (const list of tabsByGroup.values()) list.sort((a, b) => a.index - b.index);
  for (const list of ungroupedByWin.values()) list.sort((a, b) => a.index - b.index);

  const enriched = rawGroups.map((grp) => {
    const groupTabs = tabsByGroup.get(grp.id) || [];
    const firstIndex = groupTabs.length ? groupTabs[0].index : 9999;
    return { ...grp, tabs: groupTabs, firstIndex };
  });

  enriched.sort((a, b) => {
    const winA = state.windowOrder.indexOf(a.windowId);
    const winB = state.windowOrder.indexOf(b.windowId);
    if (winA !== winB) return winA - winB;
    return a.firstIndex - b.firstIndex;
  });

  state.openGroups = enriched;
  state.ungroupedByWindow = ungroupedByWin;

  const validIds = new Set(enriched.map((g) => g.id));
  for (const id of [...state.selectedOpenIds]) {
    if (!validIds.has(id)) state.selectedOpenIds.delete(id);
  }
  if (state.editingGroupId && !validIds.has(state.editingGroupId)) {
    state.editingGroupId = null;
  }

  render();
}

function getFilteredSavedGroups() {
  const q = state.searchQuery.trim().toLowerCase();
  if (!q) return state.savedGroups;
  return state.savedGroups.filter((grp) => {
    const titleMatch = (grp.title || "untitled group").toLowerCase().includes(q);
    const colorMatch = (grp.color || "").toLowerCase().includes(q);
    if (titleMatch || colorMatch) return true;
    return grp.tabs.some(
      (t) =>
        (t.title || "").toLowerCase().includes(q) ||
        (t.url || "").toLowerCase().includes(q)
    );
  });
}

function getFilteredOpenGroups() {
  const q = state.searchQuery.trim().toLowerCase();
  return state.openGroups.filter((grp) => {
    if (state.scope === "current" && grp.windowId !== state.currentWindowId) return false;
    if (!q) return true;
    const titleMatch = (grp.title || "untitled group").toLowerCase().includes(q);
    const colorMatch = (grp.color || "").toLowerCase().includes(q);
    if (titleMatch || colorMatch) return true;
    return grp.tabs.some(
      (t) =>
        (t.title || "").toLowerCase().includes(q) ||
        (t.url || "").toLowerCase().includes(q)
    );
  });
}

function getFilteredUngrouped() {
  if (!state.showUngrouped) return [];
  const q = state.searchQuery.trim().toLowerCase();
  const sections = [];
  for (const winId of state.windowOrder) {
    if (state.scope === "current" && winId !== state.currentWindowId) continue;
    let tabs = state.ungroupedByWindow.get(winId) || [];
    if (q) {
      tabs = tabs.filter(
        (t) =>
          (t.title || "").toLowerCase().includes(q) ||
          (t.url || "").toLowerCase().includes(q)
      );
    }
    if (tabs.length > 0) sections.push({ windowId: winId, tabs });
  }
  return sections;
}

// ============================================================================
// Rendering
// ============================================================================

function renderHeaderAndBanners() {
  const savedTotal = state.savedGroups.length;
  const savedTabsTotal = state.savedGroups.reduce((a, g) => a + g.tabs.length, 0);
  const openTotal = state.openGroups.length;

  els.badgeSavedCount.textContent = state.nativeLoading
    ? "…"
    : state.nativeConnected
      ? String(savedTotal)
      : "!";
  els.badgeOpenCount.textContent = String(openTotal);

  els.btnTabSaved.classList.toggle("active", state.activeSource === "saved");
  els.btnTabSaved.setAttribute("aria-selected", String(state.activeSource === "saved"));
  els.btnTabOpen.classList.toggle("active", state.activeSource === "open");
  els.btnTabOpen.setAttribute("aria-selected", String(state.activeSource === "open"));

  if (state.nativeConnected) {
    els.summaryStats.textContent = `${savedTotal} saved (${savedTabsTotal} tabs) · ${openTotal} open on strip`;
  } else {
    els.summaryStats.textContent = `${openTotal} open group${openTotal === 1 ? "" : "s"} on strip`;
  }

  // Click-Sweep Banner
  const isArmed = Boolean(state.sweepState?.active);
  const sweptCount = state.sweepState?.sweptCount || 0;
  els.btnSweepToggle.classList.toggle("is-armed", isArmed);
  els.btnSweepToggle.setAttribute("aria-pressed", String(isArmed));
  els.sweepBtnLabel.textContent = isArmed
    ? sweptCount > 0
      ? `Sweeping (${sweptCount})`
      : "Sweeping…"
    : "Click-Sweep";
  els.sweepBanner.classList.toggle("hidden", !isArmed);
  if (isArmed) {
    els.sweepBannerTitle.textContent =
      sweptCount > 0 ? `Click-Sweep Active · ${sweptCount} swept` : "Click-Sweep Active";
    const protCount = state.sweepState?.protectedGroupIds?.length || 0;
    els.sweepProtectedBadge.textContent = `${protCount} open protected`;
  }

  // Purge Confirm Dialog
  if (state.pendingPurgeGuids && state.pendingPurgeGuids.length > 0) {
    const targets = state.savedGroups.filter((g) => state.pendingPurgeGuids.includes(g.guid));
    const tabSum = targets.reduce((a, g) => a + g.tabs.length, 0);
    els.purgeConfirmDesc.textContent =
      `Permanently delete ${targets.length} Saved Tab Group${targets.length === 1 ? "" : "s"} (${tabSum} saved tabs) from profile "${state.selectedProfile}"? ` +
      `A full LevelDB backup is saved first, then Chrome closes for ~2s to write Google Sync deletion tombstones and immediately reopens your current tabs.`;
    els.orphanCheckLabel.textContent =
      state.orphanTabCount > 0
        ? `Also clean ${state.orphanTabCount} orphaned saved-tab record${state.orphanTabCount === 1 ? "" : "s"}`
        : "Also clean orphaned saved-tab records";
    els.purgeConfirmBanner.classList.remove("hidden");
  } else {
    els.purgeConfirmBanner.classList.add("hidden");
  }

  // Session Undo History
  const histCount = state.deletedHistory.length;
  els.btnHistoryToggle.classList.toggle("hidden", histCount === 0);
  if (histCount > 0) {
    els.historyBtnLabel.textContent = `Undo (${histCount})`;
  }
  if (state.showHistoryDrawer && histCount > 0) {
    els.historyDrawer.classList.remove("hidden");
    els.historyList.innerHTML = state.deletedHistory
      .map((item) => {
        const hex = CHROME_GROUP_COLORS[item.color] || CHROME_GROUP_COLORS.grey;
        const name = item.title?.trim() ? escapeHtml(item.title) : "Untitled group";
        const tabCount = item.tabs?.length || 0;
        return `
          <div class="history-item">
            <div class="history-item-left">
              <span class="history-dot" style="background:${hex}"></span>
              <span class="history-name">${name}</span>
              <span class="history-tag">${tabCount} tab${tabCount === 1 ? "" : "s"}</span>
            </div>
            <button
              type="button"
              class="restore-one-btn"
              data-history-action="restore-one"
              data-history-id="${escapeHtml(item.id)}"
            >Restore</button>
          </div>
        `;
      })
      .join("");
  } else {
    els.historyDrawer.classList.add("hidden");
  }
}

function renderSavedBarView() {
  els.openToolbarRow.classList.add("hidden");
  els.savedToolbarRow.classList.remove("hidden");
  els.openBulkActions.classList.add("hidden");
  els.savedBulkActions.classList.remove("hidden");

  // Native Bridge Status Badge & Profile selector
  els.nativeStatusBadge.classList.remove("is-connected", "is-missing");
  if (state.nativeLoading) {
    els.nativeStatusBadge.textContent = "Reading LevelDB snapshot…";
  } else if (state.nativeConnected) {
    els.nativeStatusBadge.classList.add("is-connected");
    const orphanNote = state.orphanTabCount > 0 ? ` · ${state.orphanTabCount} orphans` : "";
    els.nativeStatusBadge.textContent = `● Live Sync DB${orphanNote}`;
  } else {
    els.nativeStatusBadge.classList.add("is-missing");
    els.nativeStatusBadge.textContent = "Native Bridge Not Connected";
  }

  if (state.profiles.length > 1) {
    els.profileSelect.classList.remove("hidden");
    els.profileSelect.innerHTML = state.profiles
      .map(
        (p) =>
          `<option value="${escapeHtml(p.id)}" ${p.id === state.selectedProfile ? "selected" : ""}>${escapeHtml(p.displayName)}</option>`
      )
      .join("");
  } else {
    els.profileSelect.classList.add("hidden");
  }

  if (!state.nativeConnected && !state.nativeLoading) {
    els.bulkBar.classList.add("hidden");
    els.groupsContainer.classList.add("hidden");
    els.emptyState.classList.remove("hidden");
    els.nativeSetupCard.classList.remove("hidden");

    if (state.nativePermMissing) {
      els.emptyTitle.textContent = "Enable Optional Native Bridge Permission";
      els.emptyDesc.textContent =
        "Native Messaging is kept as an optional permission so browser-only installs stay lightweight.";
      els.nativeSetupHeading.textContent = "Step 1: Grant Optional Permission";
      els.nativeSetupText.textContent =
        "Click below to allow Tab Group Sweeper to talk to the local Native Messaging companion host (`com.roseos.tab_group_sweeper`):";
      els.nativeInstallCmd.classList.add("hidden");
      els.btnCopyNativeCmd.classList.add("hidden");
      els.btnGrantNativePerm.classList.remove("hidden");
    } else {
      const isWin = navigator.userAgent.includes("Windows");
      els.emptyTitle.textContent = "Optional Native Companion Not Installed";
      els.emptyDesc.textContent =
        "Chrome sandboxes closed Saved Tab Groups from pure browser JS. Install the open-source local host (or use Open on Strip / ⚡ Click-Sweep without it):";
      els.nativeSetupHeading.textContent = "Register Local Native Messaging Host";
      els.nativeSetupText.textContent = isWin
        ? "From the cloned repository folder, run in PowerShell (no Admin required):"
        : "From the cloned repository folder, run in your terminal:";
      els.nativeInstallCmd.textContent = isWin
        ? `cd native-host; npm install; powershell -ExecutionPolicy Bypass -File .\\install-host.ps1 -ExtensionId ${state.extensionId}`
        : `cd native-host && npm install && ./install-host.sh ${state.extensionId}`;
      els.nativeInstallCmd.classList.remove("hidden");
      els.btnCopyNativeCmd.classList.remove("hidden");
      els.btnGrantNativePerm.classList.add("hidden");
    }
    return;
  }

  els.nativeSetupCard.classList.add("hidden");

  const visible = getFilteredSavedGroups();

  if (visible.length === 0) {
    els.bulkBar.classList.add("hidden");
    els.groupsContainer.classList.add("hidden");
    els.emptyState.classList.remove("hidden");
    if (state.nativeLoading) {
      els.emptyTitle.textContent = "Reading Saved Tab Groups…";
      els.emptyDesc.textContent = "Taking a non-locking snapshot of Chrome Sync Data LevelDB.";
    } else if (state.searchQuery.trim()) {
      els.emptyTitle.textContent = "No matching Saved Tab Groups";
      els.emptyDesc.textContent = `Nothing matched "${state.searchQuery.trim()}". Press Esc to clear.`;
    } else {
      els.emptyTitle.textContent = "0 Saved Tab Groups in Chrome Sync!";
      els.emptyDesc.textContent = "Your bookmarks bar Saved Tab Groups database is completely clean.";
    }
    els.groupsContainer.innerHTML = "";
    return;
  }

  // Bulk bar for Saved Groups
  els.bulkBar.classList.remove("hidden");
  const selectedVisible = visible.filter((g) => state.selectedSavedGuids.has(g.guid));
  const totalSelected = state.selectedSavedGuids.size;
  const selectedTabSum = state.savedGroups
    .filter((g) => state.selectedSavedGuids.has(g.guid))
    .reduce((a, g) => a + g.tabs.length, 0);

  els.chkSelectAll.checked = visible.length > 0 && selectedVisible.length === visible.length;
  els.chkSelectAll.indeterminate =
    selectedVisible.length > 0 && selectedVisible.length < visible.length;
  els.bulkBar.classList.toggle("has-selection", totalSelected > 0);

  if (totalSelected > 0) {
    els.bulkCountLabel.textContent = `${totalSelected} selected (${selectedTabSum} tab${selectedTabSum === 1 ? "" : "s"})`;
    els.btnBulkPurgeSaved.disabled = false;
    els.btnBulkPurgeSaved.textContent = `Purge (${totalSelected})`;
    els.btnCopySavedMd.disabled = false;
  } else {
    els.bulkCountLabel.textContent = `Select all (${visible.length})`;
    els.btnBulkPurgeSaved.disabled = true;
    els.btnBulkPurgeSaved.textContent = "Purge Selected";
    els.btnCopySavedMd.disabled = true;
  }

  els.emptyState.classList.add("hidden");
  els.groupsContainer.classList.remove("hidden");

  // Cross-check titles against currently open groups so user sees which ones are currently open on strip
  const openTitlesColors = new Set(
    state.openGroups.map((og) => `${(og.title || "").trim()}::${og.color}`)
  );

  const q = state.searchQuery.trim().toLowerCase();
  const htmlParts = visible.map((grp) => {
    const colorHex = CHROME_GROUP_COLORS[grp.color] || CHROME_GROUP_COLORS.grey;
    const isSelected = state.selectedSavedGuids.has(grp.guid);
    const isExpanded = Boolean(q) || state.expandedSavedGuids.has(grp.guid);
    const hasTitle = Boolean(grp.title && grp.title.trim());
    const displayTitle = hasTitle ? escapeHtml(grp.title) : "Untitled group";
    const ageLabel = formatRelativeAge(grp.updatedAt || grp.createdAt);
    const isLikelyOpen = hasTitle && openTitlesColors.has(`${grp.title.trim()}::${grp.color}`);

    const tabsToRender = q
      ? grp.tabs.filter(
          (t) =>
            (grp.title || "").toLowerCase().includes(q) ||
            (t.title || "").toLowerCase().includes(q) ||
            (t.url || "").toLowerCase().includes(q)
        )
      : grp.tabs;

    const tabsHtml = tabsToRender.length
      ? tabsToRender
          .map((tab) => {
            const domain = escapeHtml(getDomainLabel(tab.url));
            const tabTitle = escapeHtml(tab.title || tab.url || "Saved Tab");
            const favSrc = escapeHtml(getFaviconUrl(tab.url));
            return `
              <div class="tab-row">
                <button
                  type="button"
                  class="tab-jump-btn"
                  data-saved-action="open-single-url"
                  data-url="${escapeHtml(tab.url)}"
                  title="Open ${tabTitle} in a new tab"
                >
                  <img class="tab-favicon" src="${favSrc}" alt="" loading="lazy" />
                  <span class="tab-title">${tabTitle}</span>
                  ${domain ? `<span class="tab-domain">${domain}</span>` : ""}
                </button>
              </div>
            `;
          })
          .join("")
      : `<div class="tab-row"><span class="tab-domain">Empty saved group (0 tabs)</span></div>`;

    return `
      <article
        class="group-card ${isSelected ? "is-selected" : ""} ${isExpanded ? "expanded" : ""}"
        style="--group-color: ${colorHex}"
        data-saved-guid="${escapeHtml(grp.guid)}"
      >
        <div class="group-header">
          <div class="group-left">
            <input
              type="checkbox"
              class="group-checkbox"
              data-saved-action="select-saved"
              data-guid="${escapeHtml(grp.guid)}"
              ${isSelected ? "checked" : ""}
              aria-label="Select saved group ${displayTitle}"
            />
            <span class="color-dot" aria-hidden="true"></span>
            <button
              type="button"
              class="group-toggle"
              data-saved-action="toggle-expand-saved"
              data-guid="${escapeHtml(grp.guid)}"
              aria-expanded="${isExpanded}"
            >
              <svg class="chevron" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true">
                <polyline points="9 18 15 12 9 6" />
              </svg>
              <span class="group-title ${hasTitle ? "" : "untitled"}">${displayTitle}</span>
              <span class="badge">${grp.tabs.length}</span>
              ${isLikelyOpen ? '<span class="badge badge-open-now" title="Currently open on tab strip">Open</span>' : ""}
              ${ageLabel ? `<span class="badge badge-date">${escapeHtml(ageLabel)}</span>` : ""}
            </button>
          </div>

          <div class="group-actions">
            <button
              type="button"
              class="card-btn"
              data-saved-action="open-saved-group"
              data-guid="${escapeHtml(grp.guid)}"
              title="Open all ${grp.tabs.length} tab(s) as an active group in this Chrome window"
            >↗ Open</button>

            <button
              type="button"
              class="card-btn"
              data-saved-action="copy-one-md"
              data-guid="${escapeHtml(grp.guid)}"
              title="Copy group links as Markdown"
            >MD</button>

            <button
              type="button"
              class="card-btn delete-btn"
              data-saved-action="purge-one-saved"
              data-guid="${escapeHtml(grp.guid)}"
              title="Stage this Saved Tab Group for LevelDB Purge"
            >Purge</button>
          </div>
        </div>

        <div class="group-tabs">
          ${tabsHtml}
        </div>
      </article>
    `;
  });

  els.groupsContainer.innerHTML = htmlParts.join("");
}

function renderOpenStripView() {
  els.savedToolbarRow.classList.add("hidden");
  els.openToolbarRow.classList.remove("hidden");
  els.savedBulkActions.classList.add("hidden");
  els.openBulkActions.classList.remove("hidden");
  els.nativeSetupCard.classList.add("hidden");

  els.btnScopeAll.classList.toggle("active", state.scope === "all");
  els.btnScopeCurrent.classList.toggle("active", state.scope === "current");
  els.btnToggleUngrouped.classList.toggle("active", state.showUngrouped);

  const visibleGroups = getFilteredOpenGroups();
  const visibleUngrouped = getFilteredUngrouped();

  if (visibleGroups.length > 0) {
    els.bulkBar.classList.remove("hidden");
    const selectedVisible = visibleGroups.filter((g) => state.selectedOpenIds.has(g.id));
    const totalSelected = state.selectedOpenIds.size;
    const selectedTabCount = state.openGroups
      .filter((g) => state.selectedOpenIds.has(g.id))
      .reduce((acc, g) => acc + g.tabs.length, 0);

    els.chkSelectAll.checked =
      visibleGroups.length > 0 && selectedVisible.length === visibleGroups.length;
    els.chkSelectAll.indeterminate =
      selectedVisible.length > 0 && selectedVisible.length < visibleGroups.length;

    els.bulkBar.classList.toggle("has-selection", totalSelected > 0);
    if (totalSelected > 0) {
      els.bulkCountLabel.textContent = `${totalSelected} selected (${selectedTabCount} tabs)`;
      els.btnBulkDelete.disabled = false;
      els.btnBulkDelete.textContent = `Delete (${totalSelected})`;
      els.btnBulkUngroup.disabled = false;
    } else {
      els.bulkCountLabel.textContent = "Select all";
      els.btnBulkDelete.disabled = true;
      els.btnBulkDelete.textContent = "Delete Selected";
      els.btnBulkUngroup.disabled = true;
    }
  } else {
    els.bulkBar.classList.add("hidden");
  }

  if (visibleGroups.length === 0 && visibleUngrouped.length === 0) {
    els.groupsContainer.classList.add("hidden");
    els.emptyState.classList.remove("hidden");
    els.emptyTitle.textContent = state.searchQuery.trim()
      ? "No matching open groups"
      : "No open tab groups on your strip";
    els.emptyDesc.textContent =
      state.savedGroups.length > 0
        ? `You have ${state.savedGroups.length} closed Saved Tab Groups — switch to the "Saved Bar (⊞)" tab above to browse or bulk-purge them without opening each one!`
        : "Groups currently open in your browser windows appear here.";
    els.groupsContainer.innerHTML = "";
    return;
  }

  els.emptyState.classList.add("hidden");
  els.groupsContainer.classList.remove("hidden");

  const multiWindow = state.windowOrder.length > 1 && state.scope === "all";
  const q = state.searchQuery.trim().toLowerCase();
  const htmlParts = [];
  let lastWinId = null;

  for (const grp of visibleGroups) {
    if (multiWindow && grp.windowId !== lastWinId) {
      lastWinId = grp.windowId;
      const winIdx = state.windowOrder.indexOf(grp.windowId) + 1;
      const isCurrent = grp.windowId === state.currentWindowId;
      htmlParts.push(`
        <div class="window-divider">
          <span>Window ${winIdx}</span>
          ${isCurrent ? '<span class="win-badge">Current Window</span>' : ""}
        </div>
      `);
    }

    const colorHex = CHROME_GROUP_COLORS[grp.color] || CHROME_GROUP_COLORS.grey;
    const isSelected = state.selectedOpenIds.has(grp.id);
    const isExpanded = Boolean(q) || state.expandedOpenIds.has(grp.id);
    const isEditing = state.editingGroupId === grp.id;
    const hasTitle = Boolean(grp.title && grp.title.trim());
    const displayTitle = hasTitle ? escapeHtml(grp.title) : "Untitled group";

    const tabsToRender = q
      ? grp.tabs.filter(
          (t) =>
            (grp.title || "").toLowerCase().includes(q) ||
            (t.title || "").toLowerCase().includes(q) ||
            (t.url || "").toLowerCase().includes(q)
        )
      : grp.tabs;

    const swatchesHtml = Object.entries(CHROME_GROUP_COLORS)
      .map(
        ([colorName, hex]) => `
        <button
          type="button"
          class="swatch-btn ${grp.color === colorName ? "active" : ""}"
          style="background:${hex}"
          data-open-action="set-color"
          data-group-id="${grp.id}"
          data-color="${colorName}"
          aria-label="Color ${colorName}"
        ></button>
      `
      )
      .join("");

    const tabsHtml = tabsToRender
      .map((tab) => {
        const domain = escapeHtml(getDomainLabel(tab.url));
        const tabTitle = escapeHtml(tab.title || tab.url || "New Tab");
        const favSrc = escapeHtml(getFaviconUrl(tab.url, tab.favIconUrl));
        return `
          <div class="tab-row" data-tab-id="${tab.id}">
            <button
              type="button"
              class="tab-jump-btn"
              data-open-action="jump-tab"
              data-tab-id="${tab.id}"
              data-window-id="${tab.windowId}"
              data-group-id="${grp.id}"
            >
              <img class="tab-favicon" src="${favSrc}" alt="" loading="lazy" />
              <span class="tab-title">${tabTitle}</span>
              ${domain ? `<span class="tab-domain">${domain}</span>` : ""}
            </button>
            <button
              type="button"
              class="tab-close-btn"
              data-open-action="close-tab"
              data-tab-id="${tab.id}"
              aria-label="Close tab"
            >&times;</button>
          </div>
        `;
      })
      .join("");

    htmlParts.push(`
      <article
        class="group-card ${isSelected ? "is-selected" : ""} ${isExpanded ? "expanded" : ""}"
        style="--group-color: ${colorHex}"
        data-group-id="${grp.id}"
      >
        <div class="group-header">
          <div class="group-left">
            <input
              type="checkbox"
              class="group-checkbox"
              data-open-action="select-open"
              data-group-id="${grp.id}"
              ${isSelected ? "checked" : ""}
              aria-label="Select ${displayTitle}"
            />
            <button
              type="button"
              class="color-dot"
              data-open-action="toggle-edit"
              data-group-id="${grp.id}"
              title="Rename or change color"
            ></button>
            <button
              type="button"
              class="group-toggle"
              data-open-action="toggle-expand-open"
              data-group-id="${grp.id}"
              aria-expanded="${isExpanded}"
            >
              <svg class="chevron" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true">
                <polyline points="9 18 15 12 9 6" />
              </svg>
              <span class="group-title ${hasTitle ? "" : "untitled"}">${displayTitle}</span>
              <span class="badge">${grp.tabs.length}</span>
              ${grp.collapsed ? '<span class="badge badge-collapsed">Collapsed</span>' : ""}
            </button>
          </div>

          <div class="group-actions">
            <button type="button" class="card-btn" data-open-action="focus-group" data-group-id="${grp.id}" title="Focus group">Focus</button>
            <button type="button" class="card-btn" data-open-action="toggle-edit" data-group-id="${grp.id}" title="Rename or recolor">Edit</button>
            <button type="button" class="card-btn" data-open-action="ungroup-single" data-group-id="${grp.id}" title="Ungroup (keep tabs)">Ungroup</button>
            <button type="button" class="card-btn delete-btn" data-open-action="delete-single" data-group-id="${grp.id}" title="Ungroup & close tabs cleanly">Delete</button>
          </div>
        </div>

        ${
          isEditing
            ? `
          <div class="group-edit-drawer">
            <div class="rename-input-wrap">
              <input type="text" class="rename-input" data-group-id="${grp.id}" value="${escapeHtml(grp.title || "")}" placeholder="Group name…" />
              <button type="button" class="save-rename-btn" data-open-action="save-rename" data-group-id="${grp.id}">Save</button>
            </div>
            <div class="color-swatches">${swatchesHtml}</div>
          </div>
        `
            : ""
        }

        <div class="group-tabs">${tabsHtml}</div>
      </article>
    `);
  }

  for (const section of visibleUngrouped) {
    const winIdx = state.windowOrder.indexOf(section.windowId) + 1;
    const label = state.windowOrder.length > 1 ? `Loose Tabs (Window ${winIdx})` : "Loose Tabs";
    const tabsHtml = section.tabs
      .map((tab) => {
        const domain = escapeHtml(getDomainLabel(tab.url));
        const tabTitle = escapeHtml(tab.title || tab.url || "New Tab");
        const favSrc = escapeHtml(getFaviconUrl(tab.url, tab.favIconUrl));
        return `
          <div class="tab-row">
            <button type="button" class="tab-jump-btn" data-open-action="jump-tab" data-tab-id="${tab.id}" data-window-id="${tab.windowId}">
              <img class="tab-favicon" src="${favSrc}" alt="" loading="lazy" />
              <span class="tab-title">${tabTitle}</span>
              ${domain ? `<span class="tab-domain">${domain}</span>` : ""}
            </button>
            <button type="button" class="tab-close-btn" data-open-action="close-tab" data-tab-id="${tab.id}">&times;</button>
          </div>
        `;
      })
      .join("");

    htmlParts.push(`
      <article class="group-card expanded" style="--group-color: #475569">
        <div class="group-header">
          <div class="group-left">
            <span class="group-title untitled">${escapeHtml(label)}</span>
            <span class="badge">${section.tabs.length}</span>
          </div>
          <div class="group-actions">
            <button type="button" class="card-btn" data-open-action="group-loose" data-window-id="${section.windowId}">+ Group Loose</button>
          </div>
        </div>
        <div class="group-tabs">${tabsHtml}</div>
      </article>
    `);
  }

  els.groupsContainer.innerHTML = htmlParts.join("");
}

function render() {
  els.btnClearSearch.classList.toggle("hidden", !state.searchQuery);
  renderHeaderAndBanners();
  if (state.activeSource === "saved") {
    renderSavedBarView();
  } else {
    renderOpenStripView();
  }
}

// ============================================================================
// Actions
// ============================================================================

function formatGroupsAsMarkdown(groups) {
  return groups
    .map((g) => {
      const heading = `### ${g.title?.trim() || "Untitled Group"} (${g.tabs.length} tabs)`;
      const lines = g.tabs.map((t) => `- [${t.title || t.url}](${t.url})`);
      return [heading, ...lines].join("\n");
    })
    .join("\n\n");
}

async function copySavedGroupsMarkdown(guids) {
  const targets = state.savedGroups.filter((g) => guids.includes(g.guid));
  if (!targets.length) return;
  const md = formatGroupsAsMarkdown(targets);
  await navigator.clipboard.writeText(md);
  showToast(`Copied ${targets.length} group${targets.length === 1 ? "" : "s"} as Markdown`);
}

async function executeConfirmedNativePurge() {
  const guids = state.pendingPurgeGuids || [];
  if (!guids.length) return;
  const cleanOrphans = Boolean(els.chkCleanOrphans.checked);

  els.btnConfirmPurge.disabled = true;
  els.btnConfirmPurge.textContent = "Backing up & closing Chrome…";

  const res = await chrome.runtime.sendMessage({
    type: "NATIVE_PURGE_SAVED_GROUPS",
    profile: state.selectedProfile,
    groupGuids: guids,
    cleanOrphans,
    relaunch: true
  });

  if (!res?.ok) {
    els.btnConfirmPurge.disabled = false;
    els.btnConfirmPurge.textContent = "Backup, Purge & Relaunch Chrome";
    showToast(`Purge error: ${res?.error || "Native host error"}`);
  }
}

function activateClickSweepMode() {
  const shouldOpenSidePanel = state.viewMode === "popup" && state.currentWindowId !== null;
  const sidePanelPromise = shouldOpenSidePanel
    ? chrome.sidePanel.open({ windowId: state.currentWindowId }).catch(() => null)
    : Promise.resolve();

  Promise.all([
    chrome.runtime.sendMessage({ type: "ARM_SWEEP_MODE" }),
    sidePanelPromise
  ]).then(([res]) => {
    if (shouldOpenSidePanel) {
      window.close();
      return;
    }
    if (res?.ok) {
      state.sweepState = res.sweepState;
      render();
    }
  });
}

async function cleanDeleteOpenGroups(groupIds) {
  if (!groupIds.length) return;
  state.isMutating = true;
  try {
    const res = await chrome.runtime.sendMessage({ type: "CLEAN_DELETE_GROUPS", groupIds });
    for (const id of groupIds) {
      state.selectedOpenIds.delete(id);
      state.expandedOpenIds.delete(id);
    }
    if (res?.ok && res.deletedGroups > 0) {
      showToast(`Deleted ${res.deletedGroups} open group(s) (${res.deletedTabs} tabs)`, true);
    }
  } finally {
    state.isMutating = false;
    await syncSessionStatusFromBackground();
    await refreshOpenGroups();
  }
}

async function ungroupOpenGroups(groupIds) {
  const targets = state.openGroups.filter((g) => groupIds.includes(g.id));
  const tabIds = targets.flatMap((g) => g.tabs.map((t) => t.id));
  if (!tabIds.length) return;
  state.isMutating = true;
  try {
    await chrome.tabs.ungroup(tabIds);
    for (const id of groupIds) state.selectedOpenIds.delete(id);
  } finally {
    state.isMutating = false;
    await refreshOpenGroups();
  }
}

// ============================================================================
// Event Bindings
// ============================================================================

function bindEvents() {
  els.groupsContainer.addEventListener(
    "error",
    (e) => {
      if (e.target?.tagName === "IMG" && e.target.src !== FALLBACK_ICON_DATA_URI) {
        e.target.src = FALLBACK_ICON_DATA_URI;
      }
    },
    true
  );

  // Source Tab Switcher
  els.btnTabSaved.addEventListener("click", () => {
    state.activeSource = "saved";
    state.pendingPurgeGuids = null;
    savePrefs();
    render();
  });

  els.btnTabOpen.addEventListener("click", () => {
    state.activeSource = "open";
    state.pendingPurgeGuids = null;
    savePrefs();
    render();
  });

  // View Switchers
  els.btnOpenSidePanel.addEventListener("click", () => {
    if (state.currentWindowId !== null) {
      chrome.sidePanel.open({ windowId: state.currentWindowId }).then(() => {
        if (state.viewMode === "popup") window.close();
      });
    }
  });

  els.btnOpenTab.addEventListener("click", async () => {
    await chrome.tabs.create({ url: chrome.runtime.getURL("app.html?view=tab") });
    if (state.viewMode === "popup") window.close();
  });

  // Click-Sweep & Undo History
  els.btnSweepToggle.addEventListener("click", async () => {
    if (state.sweepState?.active) {
      const res = await chrome.runtime.sendMessage({ type: "DISARM_SWEEP_MODE" });
      if (res?.ok) state.sweepState = res.sweepState;
      render();
    } else {
      activateClickSweepMode();
    }
  });

  els.btnStopSweep.addEventListener("click", async () => {
    const res = await chrome.runtime.sendMessage({ type: "DISARM_SWEEP_MODE" });
    if (res?.ok) state.sweepState = res.sweepState;
    render();
  });

  els.btnHistoryToggle.addEventListener("click", () => {
    state.showHistoryDrawer = !state.showHistoryDrawer;
    renderHeaderAndBanners();
  });

  els.btnCloseHistory.addEventListener("click", () => {
    state.showHistoryDrawer = false;
    renderHeaderAndBanners();
  });

  const undoLatest = async () => {
    els.toastBar.classList.add("hidden");
    await chrome.runtime.sendMessage({ type: "RESTORE_LAST_BATCH" });
    await syncSessionStatusFromBackground();
    await refreshOpenGroups();
  };
  els.btnUndoLatest.addEventListener("click", undoLatest);
  els.btnToastUndo.addEventListener("click", undoLatest);
  els.btnToastDismiss.addEventListener("click", () => els.toastBar.classList.add("hidden"));

  els.btnClearHistory.addEventListener("click", async () => {
    await chrome.runtime.sendMessage({ type: "CLEAR_DELETED_HISTORY" });
    await syncSessionStatusFromBackground();
    render();
  });

  els.historyList.addEventListener("click", async (e) => {
    const btn = e.target.closest('[data-history-action="restore-one"]');
    if (!btn) return;
    await chrome.runtime.sendMessage({
      type: "RESTORE_SINGLE_ITEM",
      historyId: btn.dataset.historyId
    });
    await syncSessionStatusFromBackground();
    await refreshOpenGroups();
  });

  // Saved Bar Controls
  els.btnRefreshSaved.addEventListener("click", refreshNativeSavedGroups);

  els.profileSelect.addEventListener("change", (e) => {
    state.selectedProfile = e.target.value;
    state.selectedSavedGuids.clear();
    savePrefs();
    refreshNativeSavedGroups();
  });

  els.btnGrantNativePerm.addEventListener("click", () => {
    chrome.permissions.request({ permissions: ["nativeMessaging"] }).then((granted) => {
      if (granted) {
        refreshNativeSavedGroups();
      }
    });
  });

  els.btnCopyNativeCmd.addEventListener("click", async () => {
    await navigator.clipboard.writeText(els.nativeInstallCmd.textContent);
    showToast("Copied PowerShell install command to clipboard");
  });

  // Search & Shortcuts
  els.searchInput.addEventListener("input", (e) => {
    state.searchQuery = e.target.value;
    render();
  });

  els.btnClearSearch.addEventListener("click", () => {
    state.searchQuery = "";
    els.searchInput.value = "";
    els.searchInput.focus();
    render();
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "/" && document.activeElement?.tagName !== "INPUT") {
      e.preventDefault();
      els.searchInput.focus();
      els.searchInput.select();
    } else if (e.key === "Escape") {
      if (state.pendingPurgeGuids) {
        state.pendingPurgeGuids = null;
        render();
        e.preventDefault();
      } else if (state.editingGroupId) {
        state.editingGroupId = null;
        render();
        e.preventDefault();
      } else if (state.searchQuery) {
        state.searchQuery = "";
        els.searchInput.value = "";
        render();
        e.preventDefault();
      }
    }
  });

  // Open Strip Toolbar
  els.btnScopeAll.addEventListener("click", () => {
    state.scope = "all";
    savePrefs();
    render();
  });
  els.btnScopeCurrent.addEventListener("click", () => {
    state.scope = "current";
    savePrefs();
    render();
  });
  els.btnToggleUngrouped.addEventListener("click", () => {
    state.showUngrouped = !state.showUngrouped;
    savePrefs();
    render();
  });
  els.btnCollapseAll.addEventListener("click", async () => {
    await Promise.all(
      getFilteredOpenGroups().map((g) => chrome.tabGroups.update(g.id, { collapsed: true }).catch(() => null))
    );
    await refreshOpenGroups();
  });
  els.btnExpandAll.addEventListener("click", async () => {
    await Promise.all(
      getFilteredOpenGroups().map((g) => chrome.tabGroups.update(g.id, { collapsed: false }).catch(() => null))
    );
    await refreshOpenGroups();
  });

  // Bulk Checkbox (Adapts to active tab)
  els.chkSelectAll.addEventListener("change", (e) => {
    if (state.activeSource === "saved") {
      for (const g of getFilteredSavedGroups()) {
        if (e.target.checked) state.selectedSavedGuids.add(g.guid);
        else state.selectedSavedGuids.delete(g.guid);
      }
    } else {
      for (const g of getFilteredOpenGroups()) {
        if (e.target.checked) state.selectedOpenIds.add(g.id);
        else state.selectedOpenIds.delete(g.id);
      }
    }
    render();
  });

  // Saved Bulk Quick-Selects & Purge
  els.btnSelectUntitled.addEventListener("click", () => {
    for (const g of getFilteredSavedGroups()) {
      if (!g.title || !g.title.trim()) state.selectedSavedGuids.add(g.guid);
    }
    render();
  });

  els.btnSelectTiny.addEventListener("click", () => {
    for (const g of getFilteredSavedGroups()) {
      if (g.tabs.length <= 1) state.selectedSavedGuids.add(g.guid);
    }
    render();
  });

  els.btnCopySavedMd.addEventListener("click", () => {
    copySavedGroupsMarkdown([...state.selectedSavedGuids]);
  });

  els.btnBulkPurgeSaved.addEventListener("click", () => {
    const guids = [...state.selectedSavedGuids];
    if (guids.length) {
      state.pendingPurgeGuids = guids;
      renderHeaderAndBanners();
    }
  });

  els.btnCancelPurge.addEventListener("click", () => {
    state.pendingPurgeGuids = null;
    renderHeaderAndBanners();
  });

  els.btnConfirmPurge.addEventListener("click", executeConfirmedNativePurge);

  // Open Strip Bulk Actions
  els.btnSelectCollapsed.addEventListener("click", () => {
    for (const g of getFilteredOpenGroups()) {
      if (g.collapsed) state.selectedOpenIds.add(g.id);
    }
    render();
  });

  els.btnBulkDelete.addEventListener("click", () => {
    cleanDeleteOpenGroups([...state.selectedOpenIds]);
  });

  els.btnBulkUngroup.addEventListener("click", () => {
    ungroupOpenGroups([...state.selectedOpenIds]);
  });

  // Delegated Container Clicks (Saved Bar + Open Strip)
  els.groupsContainer.addEventListener("click", async (e) => {
    // 1. Saved Bar actions
    const savedEl = e.target.closest("[data-saved-action]");
    if (savedEl) {
      const action = savedEl.dataset.savedAction;
      const guid = savedEl.dataset.guid;
      switch (action) {
        case "select-saved": {
          if (savedEl.checked) state.selectedSavedGuids.add(guid);
          else state.selectedSavedGuids.delete(guid);
          render();
          break;
        }
        case "toggle-expand-saved": {
          if (state.expandedSavedGuids.has(guid)) state.expandedSavedGuids.delete(guid);
          else state.expandedSavedGuids.add(guid);
          render();
          break;
        }
        case "open-saved-group": {
          const grp = state.savedGroups.find((g) => g.guid === guid);
          if (grp) {
            const res = await chrome.runtime.sendMessage({
              type: "OPEN_SAVED_GROUP",
              savedGroup: grp,
              windowId: state.currentWindowId
            });
            if (res?.ok) {
              showToast(`Opened "${grp.title || "Untitled group"}" (${res.openedTabs} tabs)`);
              await refreshOpenGroups();
            }
          }
          break;
        }
        case "copy-one-md": {
          await copySavedGroupsMarkdown([guid]);
          break;
        }
        case "purge-one-saved": {
          state.selectedSavedGuids.add(guid);
          state.pendingPurgeGuids = [guid];
          render();
          break;
        }
        case "open-single-url": {
          const url = savedEl.dataset.url;
          if (url) await chrome.tabs.create({ url, active: true });
          break;
        }
      }
      return;
    }

    // 2. Open Strip actions
    const openEl = e.target.closest("[data-open-action]");
    if (!openEl) return;
    const action = openEl.dataset.openAction;
    const groupId = openEl.dataset.groupId ? Number(openEl.dataset.groupId) : null;
    const tabId = openEl.dataset.tabId ? Number(openEl.dataset.tabId) : null;
    const windowId = openEl.dataset.windowId ? Number(openEl.dataset.windowId) : null;

    switch (action) {
      case "select-open": {
        if (openEl.checked) state.selectedOpenIds.add(groupId);
        else state.selectedOpenIds.delete(groupId);
        render();
        break;
      }
      case "toggle-expand-open": {
        if (state.expandedOpenIds.has(groupId)) state.expandedOpenIds.delete(groupId);
        else state.expandedOpenIds.add(groupId);
        render();
        break;
      }
      case "focus-group": {
        const grp = state.openGroups.find((g) => g.id === groupId);
        if (grp && grp.tabs.length) {
          await chrome.tabGroups.update(groupId, { collapsed: false });
          const targetTab = grp.tabs.find((t) => t.active) || grp.tabs[0];
          await chrome.windows.update(grp.windowId, { focused: true });
          await chrome.tabs.update(targetTab.id, { active: true });
        }
        break;
      }
      case "toggle-edit": {
        state.editingGroupId = state.editingGroupId === groupId ? null : groupId;
        render();
        break;
      }
      case "save-rename": {
        const input = els.groupsContainer.querySelector(`.rename-input[data-group-id="${groupId}"]`);
        if (input) await chrome.tabGroups.update(groupId, { title: input.value.trim() });
        state.editingGroupId = null;
        await refreshOpenGroups();
        break;
      }
      case "set-color": {
        const color = openEl.dataset.color;
        if (color) {
          await chrome.tabGroups.update(groupId, { color });
          await refreshOpenGroups();
        }
        break;
      }
      case "ungroup-single": {
        await ungroupOpenGroups([groupId]);
        break;
      }
      case "delete-single": {
        await cleanDeleteOpenGroups([groupId]);
        break;
      }
      case "jump-tab": {
        if (groupId) await chrome.tabGroups.update(groupId, { collapsed: false }).catch(() => null);
        if (windowId) await chrome.windows.update(windowId, { focused: true });
        if (tabId) await chrome.tabs.update(tabId, { active: true });
        break;
      }
      case "close-tab": {
        if (tabId) {
          await chrome.tabs.remove(tabId);
          await refreshOpenGroups();
        }
        break;
      }
      case "group-loose": {
        const loose = (state.ungroupedByWindow.get(windowId) || []).filter(
          (t) => !t.pinned && !t.url?.startsWith(chrome.runtime.getURL(""))
        );
        if (loose.length) {
          const newGid = await chrome.tabs.group({
            tabIds: loose.map((t) => t.id),
            createProperties: { windowId }
          });
          await chrome.tabGroups.update(newGid, { title: "Loose Tabs", color: "blue" });
          await refreshOpenGroups();
        }
        break;
      }
    }
  });

  els.groupsContainer.addEventListener("keydown", async (e) => {
    if (e.key === "Enter" && e.target.classList.contains("rename-input")) {
      e.preventDefault();
      const groupId = Number(e.target.dataset.groupId);
      await chrome.tabGroups.update(groupId, { title: e.target.value.trim() });
      state.editingGroupId = null;
      await refreshOpenGroups();
    }
  });

  chrome.runtime.onMessage.addListener(async (msg) => {
    if (msg?.type === "STATE_CHANGED") {
      await syncSessionStatusFromBackground();
      await refreshOpenGroups();
    }
  });

  let syncTimer = null;
  const scheduleOpenRefresh = () => {
    if (state.isMutating) return;
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = setTimeout(() => refreshOpenGroups(), 80);
  };

  chrome.tabGroups.onCreated.addListener(scheduleOpenRefresh);
  chrome.tabGroups.onUpdated.addListener(scheduleOpenRefresh);
  chrome.tabGroups.onRemoved.addListener(scheduleOpenRefresh);
  chrome.tabs.onCreated.addListener(scheduleOpenRefresh);
  chrome.tabs.onRemoved.addListener(scheduleOpenRefresh);
  chrome.tabs.onUpdated.addListener((_id, info) => {
    if (info.title || info.groupId !== undefined || info.url) scheduleOpenRefresh();
  });
}

async function init() {
  const params = new URLSearchParams(window.location.search);
  const view = params.get("view") || "popup";
  state.viewMode = ["popup", "sidepanel", "tab"].includes(view) ? view : "popup";
  document.body.dataset.view = state.viewMode;

  if (state.viewMode === "sidepanel") els.btnOpenSidePanel.classList.add("hidden");
  else if (state.viewMode === "tab") els.btnOpenTab.classList.add("hidden");

  const currentWin = await chrome.windows.getCurrent();
  state.currentWindowId = currentWin?.id ?? null;

  await loadPrefsAndSession();
  bindEvents();

  await Promise.all([refreshOpenGroups(), refreshNativeSavedGroups()]);

  if (state.viewMode === "popup") {
    els.searchInput.focus();
  }
}

init();
