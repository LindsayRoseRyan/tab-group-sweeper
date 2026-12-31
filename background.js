// Background Service Worker (MV3):
// 1. Native Messaging Bridge (`com.roseos.tab_group_sweeper`) to read all closed Saved Tab Groups live
//    from Chrome's Sync Data LevelDB and schedule atomic USS tombstone bulk-purges with automatic backups.
// 2. Transactional Clean-Delete (`ungroup` -> settle -> `remove`) for currently open tab groups.
// 3. Browser-only fallback "Sweep Saved Bar Mode" + 40-group session Undo/Restore history.

const NATIVE_HOST_NAME = "com.roseos.tab_group_sweeper";

const MENU_SIDE_PANEL = "open-side-panel";
const MENU_FULL_TAB = "open-full-tab";
const MENU_TOGGLE_SWEEP = "toggle-sweep-mode";

const HISTORY_STORAGE_KEY = "deletedGroupsHistory";
const SWEEP_STATE_KEY = "sweepModeState";
const SWEEP_ALARM_NAME = "sweep-mode-auto-disarm";
const SWEEP_TIMEOUT_MS = 15 * 60 * 1000;
const UNGROUP_SETTLE_MS = 80;
const SWEEP_STABILIZE_MS = 360;
const SWEEP_MAX_WAIT_MS = 1400;

let isRestoringGroup = false;
const pendingSweepTimers = new Map();

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeHistoryId() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Security Guardrail: Strictly allow only http(s) and chrome://newtab URLs when
 * reopening saved or deleted tabs, neutralizing javascript:, data:, or file: URIs.
 */
function sanitizeRestorableUrl(rawUrl) {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed || trimmed === "chrome://newtab" || trimmed === "chrome://newtab/") {
    return "chrome://newtab/";
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.toString();
    }
  } catch {
    // Fall through to safe default
  }
  return "chrome://newtab/";
}

// ============================================================================
// Native Messaging Bridge Helpers
// ============================================================================

async function callNativeHost(payload) {
  const hasPerm = await chrome.permissions.contains({ permissions: ["nativeMessaging"] });
  if (!hasPerm) {
    return {
      ok: false,
      permissionMissing: true,
      extensionId: chrome.runtime.id,
      error: "Optional nativeMessaging permission not granted yet."
    };
  }
  if (!chrome.runtime.sendNativeMessage) {
    return {
      ok: false,
      nativeUnavailable: true,
      extensionId: chrome.runtime.id,
      error: "Native Messaging API unavailable until extension reload."
    };
  }
  try {
    const response = await chrome.runtime.sendNativeMessage(NATIVE_HOST_NAME, payload);
    return response || { ok: false, error: "Empty response from native host" };
  } catch (err) {
    return {
      ok: false,
      nativeUnavailable: true,
      extensionId: chrome.runtime.id,
      error: err?.message || String(err)
    };
  }
}

async function openSavedGroupInWindow(savedGroup, targetWindowId) {
  const openWindows = await chrome.windows.getAll({ windowTypes: ["normal"] });
  const validWinIds = new Set(openWindows.map((w) => w.id));
  let winId = validWinIds.has(targetWindowId) ? targetWindowId : openWindows[0]?.id;
  if (!winId) {
    const createdWin = await chrome.windows.create({});
    winId = createdWin.id;
  }

  isRestoringGroup = true;
  try {
    const tabIds = [];
    const tabs = Array.isArray(savedGroup.tabs) && savedGroup.tabs.length
      ? savedGroup.tabs
      : [{ url: "chrome://newtab/" }];

    for (const t of tabs) {
      try {
        const created = await chrome.tabs.create({
          windowId: winId,
          url: sanitizeRestorableUrl(t.url),
          active: false
        });
        if (created?.id) tabIds.push(created.id);
      } catch {
        const fallback = await chrome.tabs.create({
          windowId: winId,
          url: "chrome://newtab/",
          active: false
        });
        if (fallback?.id) tabIds.push(fallback.id);
      }
    }

    if (tabIds.length) {
      const groupId = await chrome.tabs.group({
        tabIds,
        createProperties: { windowId: winId }
      });
      await protectGroupId(groupId);
      await chrome.tabGroups.update(groupId, {
        title: savedGroup.title || "",
        color: savedGroup.color || "grey",
        collapsed: false
      });
      await chrome.windows.update(winId, { focused: true });
      await chrome.tabs.update(tabIds[0], { active: true });
      return { ok: true, groupId, openedTabs: tabIds.length };
    }
    return { ok: false, error: "No tabs opened" };
  } finally {
    await sleep(120);
    isRestoringGroup = false;
    await updateBadge();
    broadcastStateChanged({ event: "SAVED_GROUP_OPENED" });
  }
}

// ============================================================================
// Session State Helpers
// ============================================================================

async function getSweepState() {
  const data = await chrome.storage.session.get(SWEEP_STATE_KEY);
  const raw = data[SWEEP_STATE_KEY];
  if (!raw || !raw.active) {
    return { active: false, armedAt: 0, expiresAt: 0, protectedGroupIds: [], sweptCount: 0 };
  }
  if (raw.expiresAt && Date.now() > raw.expiresAt) {
    await disarmSweepMode();
    return { active: false, armedAt: 0, expiresAt: 0, protectedGroupIds: [], sweptCount: 0 };
  }
  return raw;
}

async function getDeletedHistory() {
  const data = await chrome.storage.session.get(HISTORY_STORAGE_KEY);
  return Array.isArray(data[HISTORY_STORAGE_KEY]) ? data[HISTORY_STORAGE_KEY] : [];
}

async function appendDeletedHistory(snapshots) {
  if (!snapshots.length) return;
  const current = await getDeletedHistory();
  const updated = [...snapshots, ...current].slice(0, 40);
  await chrome.storage.session.set({ [HISTORY_STORAGE_KEY]: updated });
}

function broadcastStateChanged(payload = {}) {
  chrome.runtime.sendMessage({ type: "STATE_CHANGED", ...payload }).catch(() => {});
}

// ============================================================================
// Badge & Context Menus
// ============================================================================

async function updateBadge() {
  try {
    const sweep = await getSweepState();
    if (sweep.active) {
      const text = sweep.sweptCount > 0 ? `⚡${sweep.sweptCount}` : "⚡";
      await chrome.action.setBadgeText({ text });
      await chrome.action.setBadgeBackgroundColor({ color: "#d97706" });
      if (chrome.action.setBadgeTextColor) {
        await chrome.action.setBadgeTextColor({ color: "#ffffff" });
      }
      return;
    }

    const groups = await chrome.tabGroups.query({});
    const count = groups.length;
    await chrome.action.setBadgeText({ text: count > 0 ? String(count) : "" });
    if (count > 0) {
      await chrome.action.setBadgeBackgroundColor({ color: "#334155" });
      if (chrome.action.setBadgeTextColor) {
        await chrome.action.setBadgeTextColor({ color: "#f8fafc" });
      }
    }
  } catch (err) {
    console.warn("Failed to update badge:", err);
  }
}

function setupContextMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_SIDE_PANEL,
      title: "Open Tab Groups in Side Panel",
      contexts: ["action"]
    });
    chrome.contextMenus.create({
      id: MENU_FULL_TAB,
      title: "Open Tab Groups in Full Tab",
      contexts: ["action"]
    });
    chrome.contextMenus.create({
      id: MENU_TOGGLE_SWEEP,
      title: "Toggle ⚡ Click-Sweep Mode",
      contexts: ["action"]
    });
  });
}

// ============================================================================
// Sweep Saved Bar Mode (Browser-Only Fallback)
// ============================================================================

async function armSweepMode() {
  const openGroups = await chrome.tabGroups.query({});
  const now = Date.now();
  const nextState = {
    active: true,
    armedAt: now,
    expiresAt: now + SWEEP_TIMEOUT_MS,
    protectedGroupIds: openGroups.map((g) => g.id),
    sweptCount: 0
  };
  await chrome.storage.session.set({ [SWEEP_STATE_KEY]: nextState });
  await chrome.alarms.create(SWEEP_ALARM_NAME, { delayInMinutes: 15 });
  await updateBadge();
  broadcastStateChanged({ sweepState: nextState });
  return nextState;
}

async function disarmSweepMode() {
  for (const entry of pendingSweepTimers.values()) {
    clearTimeout(entry.timer);
  }
  pendingSweepTimers.clear();

  const nextState = {
    active: false,
    armedAt: 0,
    expiresAt: 0,
    protectedGroupIds: [],
    sweptCount: 0
  };
  await chrome.storage.session.set({ [SWEEP_STATE_KEY]: nextState });
  await chrome.alarms.clear(SWEEP_ALARM_NAME);
  await updateBadge();
  broadcastStateChanged({ sweepState: nextState });
  return nextState;
}

async function bumpSweepLeaseAndCount(addedCount = 1) {
  const sweep = await getSweepState();
  if (!sweep.active) return;
  sweep.sweptCount = (sweep.sweptCount || 0) + addedCount;
  sweep.expiresAt = Date.now() + SWEEP_TIMEOUT_MS;
  await chrome.storage.session.set({ [SWEEP_STATE_KEY]: sweep });
  await chrome.alarms.create(SWEEP_ALARM_NAME, { delayInMinutes: 15 });
  await updateBadge();
}

async function protectGroupId(groupId) {
  const sweep = await getSweepState();
  if (!sweep.active) return;
  if (!sweep.protectedGroupIds.includes(groupId)) {
    sweep.protectedGroupIds.push(groupId);
    await chrome.storage.session.set({ [SWEEP_STATE_KEY]: sweep });
  }
}

function scheduleSweepForGroup(groupId) {
  const existing = pendingSweepTimers.get(groupId);
  const firstSeenAt = existing ? existing.firstSeenAt : Date.now();
  if (existing) clearTimeout(existing.timer);

  const elapsed = Date.now() - firstSeenAt;
  const delay = elapsed >= SWEEP_MAX_WAIT_MS ? 40 : SWEEP_STABILIZE_MS;

  const timer = setTimeout(async () => {
    pendingSweepTimers.delete(groupId);
    await executeAutoSweepGroup(groupId);
  }, delay);

  pendingSweepTimers.set(groupId, { timer, firstSeenAt });
}

async function executeAutoSweepGroup(groupId) {
  if (isRestoringGroup) return;
  const sweep = await getSweepState();
  if (!sweep.active) return;
  if (sweep.protectedGroupIds.includes(groupId)) return;

  await cleanDeleteGroupsByIds([groupId], "swept");
  await bumpSweepLeaseAndCount(1);
  broadcastStateChanged({ event: "GROUP_SWEPT" });
}

// ============================================================================
// Transactional Clean Delete (`ungroup` -> settle -> `remove`) & Restore
// ============================================================================

async function cleanDeleteGroupsByIds(groupIds, source = "manual") {
  const snapshots = [];
  const batchId = makeHistoryId();
  const tabsToCloseByWindow = new Map();
  const allTabIds = [];

  for (const groupId of groupIds) {
    try {
      const grp = await chrome.tabGroups.get(groupId);
      const tabs = await chrome.tabs.query({ groupId });
      tabs.sort((a, b) => a.index - b.index);
      if (!tabs.length) continue;

      snapshots.push({
        id: makeHistoryId(),
        batchId,
        source,
        deletedAt: Date.now(),
        title: grp.title || "",
        color: grp.color || "grey",
        collapsed: Boolean(grp.collapsed),
        windowId: grp.windowId,
        tabs: tabs.map((t) => ({
          url: t.pendingUrl || t.url || "chrome://newtab/",
          title: t.title || t.pendingUrl || t.url || "Tab",
          pinned: Boolean(t.pinned)
        }))
      });

      if (!tabsToCloseByWindow.has(grp.windowId)) {
        tabsToCloseByWindow.set(grp.windowId, new Set());
      }
      const winSet = tabsToCloseByWindow.get(grp.windowId);
      for (const t of tabs) {
        winSet.add(t.id);
        allTabIds.push(t.id);
      }
    } catch {
      // Group already closed
    }
  }

  if (!allTabIds.length) {
    return { deletedGroups: 0, deletedTabs: 0, snapshots: [] };
  }

  await appendDeletedHistory(snapshots);

  for (const [windowId, closingSet] of tabsToCloseByWindow.entries()) {
    try {
      const winTabs = await chrome.tabs.query({ windowId });
      const remaining = winTabs.filter((t) => !closingSet.has(t.id));
      if (winTabs.length > 0 && remaining.length === 0) {
        await chrome.tabs.create({ windowId, active: true });
      }
    } catch {
      // Window closed
    }
  }

  try {
    await chrome.tabs.ungroup(allTabIds);
  } catch (err) {
    console.warn("Ungroup warning:", err);
  }

  await sleep(UNGROUP_SETTLE_MS);

  try {
    await chrome.tabs.remove(allTabIds);
  } catch (err) {
    console.warn("Tab remove warning:", err);
  }

  await updateBadge();
  broadcastStateChanged({
    event: "GROUPS_DELETED",
    source,
    snapshots
  });

  return {
    deletedGroups: snapshots.length,
    deletedTabs: allTabIds.length,
    snapshots
  };
}

async function restoreHistoryItems(targetEntries) {
  if (!targetEntries.length) return { restored: 0 };

  isRestoringGroup = true;
  let restoredCount = 0;

  try {
    const openWindows = await chrome.windows.getAll({ windowTypes: ["normal"] });
    const openWinIds = new Set(openWindows.map((w) => w.id));
    let fallbackWinId = openWindows[0]?.id;
    if (!fallbackWinId) {
      const createdWin = await chrome.windows.create({});
      fallbackWinId = createdWin.id;
      openWinIds.add(fallbackWinId);
    }

    const restoredIds = new Set(targetEntries.map((e) => e.id));

    for (const snap of targetEntries) {
      const targetWinId = openWinIds.has(snap.windowId) ? snap.windowId : fallbackWinId;
      const createdTabIds = [];

      for (const tabInfo of snap.tabs || []) {
        try {
          const created = await chrome.tabs.create({
            windowId: targetWinId,
            url: sanitizeRestorableUrl(tabInfo.url),
            active: false
          });
          if (created?.id) createdTabIds.push(created.id);
        } catch {
          const fallbackTab = await chrome.tabs.create({
            windowId: targetWinId,
            url: "chrome://newtab/",
            active: false
          });
          if (fallbackTab?.id) createdTabIds.push(fallbackTab.id);
        }
      }

      if (createdTabIds.length > 0) {
        const newGroupId = await chrome.tabs.group({
          tabIds: createdTabIds,
          createProperties: { windowId: targetWinId }
        });
        await protectGroupId(newGroupId);
        await chrome.tabGroups.update(newGroupId, {
          title: snap.title || "",
          color: snap.color || "grey",
          collapsed: Boolean(snap.collapsed)
        });
        restoredCount++;
      }
    }

    const history = await getDeletedHistory();
    const remaining = history.filter((item) => !restoredIds.has(item.id));
    await chrome.storage.session.set({ [HISTORY_STORAGE_KEY]: remaining });
  } finally {
    await sleep(120);
    isRestoringGroup = false;
    await updateBadge();
    broadcastStateChanged({ event: "GROUPS_RESTORED" });
  }

  return { restored: restoredCount };
}

// ============================================================================
// Event Listeners & Message Router
// ============================================================================

chrome.runtime.onInstalled.addListener(() => {
  setupContextMenus();
  updateBadge();
});

chrome.runtime.onStartup.addListener(() => {
  updateBadge();
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === SWEEP_ALARM_NAME) {
    await disarmSweepMode();
  }
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  const windowId = tab?.windowId ?? (await chrome.windows.getCurrent()).id;
  if (info.menuItemId === MENU_SIDE_PANEL) {
    await chrome.sidePanel.open({ windowId });
  } else if (info.menuItemId === MENU_FULL_TAB) {
    await chrome.tabs.create({ url: chrome.runtime.getURL("app.html?view=tab") });
  } else if (info.menuItemId === MENU_TOGGLE_SWEEP) {
    const sweep = await getSweepState();
    if (sweep.active) {
      await disarmSweepMode();
    } else {
      await armSweepMode();
      await chrome.sidePanel.open({ windowId });
    }
  }
});

chrome.tabGroups.onCreated.addListener(async (group) => {
  updateBadge();
  if (isRestoringGroup) return;
  const sweep = await getSweepState();
  if (!sweep.active) return;
  if (sweep.protectedGroupIds.includes(group.id)) return;
  scheduleSweepForGroup(group.id);
});

chrome.tabGroups.onUpdated.addListener(async (group) => {
  if (isRestoringGroup) return;
  if (pendingSweepTimers.has(group.id)) {
    scheduleSweepForGroup(group.id);
  }
});

chrome.tabs.onUpdated.addListener(async (_tabId, changeInfo) => {
  if (isRestoringGroup) return;
  if (
    changeInfo.groupId &&
    changeInfo.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE &&
    pendingSweepTimers.has(changeInfo.groupId)
  ) {
    scheduleSweepForGroup(changeInfo.groupId);
  }
});

chrome.tabGroups.onRemoved.addListener(updateBadge);
chrome.windows.onRemoved.addListener(updateBadge);

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (sender?.id && sender.id !== chrome.runtime.id) {
    sendResponse({ ok: false, error: "Unauthorized message sender" });
    return false;
  }
  (async () => {
    switch (msg?.type) {
      case "GET_SESSION_STATUS": {
        const [sweepState, history] = await Promise.all([getSweepState(), getDeletedHistory()]);
        sendResponse({ ok: true, sweepState, history, extensionId: chrome.runtime.id });
        break;
      }
      case "NATIVE_LIST_SAVED_GROUPS": {
        const res = await callNativeHost({
          action: "LIST_SAVED_GROUPS",
          profile: msg.profile || "Default"
        });
        sendResponse(res);
        break;
      }
      case "NATIVE_PURGE_SAVED_GROUPS": {
        const res = await callNativeHost({
          action: "SCHEDULE_BULK_PURGE",
          profile: msg.profile || "Default",
          groupGuids: msg.groupGuids || [],
          cleanOrphans: msg.cleanOrphans !== false,
          relaunch: msg.relaunch !== false
        });
        sendResponse(res);
        break;
      }
      case "OPEN_SAVED_GROUP": {
        const res = await openSavedGroupInWindow(msg.savedGroup, msg.windowId);
        sendResponse(res);
        break;
      }
      case "ARM_SWEEP_MODE": {
        const sweepState = await armSweepMode();
        sendResponse({ ok: true, sweepState });
        break;
      }
      case "DISARM_SWEEP_MODE": {
        const sweepState = await disarmSweepMode();
        sendResponse({ ok: true, sweepState });
        break;
      }
      case "CLEAN_DELETE_GROUPS": {
        const result = await cleanDeleteGroupsByIds(msg.groupIds || [], "manual");
        sendResponse({ ok: true, ...result });
        break;
      }
      case "RESTORE_LAST_BATCH": {
        const history = await getDeletedHistory();
        if (!history.length) {
          sendResponse({ ok: true, restored: 0 });
          break;
        }
        const latestBatchId = history[0].batchId;
        const batchItems = latestBatchId
          ? history.filter((h) => h.batchId === latestBatchId)
          : [history[0]];
        const res = await restoreHistoryItems(batchItems);
        sendResponse({ ok: true, ...res });
        break;
      }
      case "RESTORE_SINGLE_ITEM": {
        const history = await getDeletedHistory();
        const item = history.find((h) => h.id === msg.historyId);
        const res = item ? await restoreHistoryItems([item]) : { restored: 0 };
        sendResponse({ ok: true, ...res });
        break;
      }
      case "CLEAR_DELETED_HISTORY": {
        await chrome.storage.session.set({ [HISTORY_STORAGE_KEY]: [] });
        broadcastStateChanged({ event: "HISTORY_CLEARED" });
        sendResponse({ ok: true });
        break;
      }
      default:
        sendResponse({ ok: false, error: "Unknown message type" });
    }
  })();
  return true;
});

updateBadge();
