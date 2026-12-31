import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test, expect, chromium } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = path.resolve(__dirname, "..");

const WCAG_22_AA_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

async function launchExtensionContext() {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-tgs-ext-"));
  const context = await chromium.launchPersistentContext(userDataDir, {
    channel: "chromium",
    headless: true,
    args: [
      `--disable-extensions-except=${EXT_ROOT}`,
      `--load-extension=${EXT_ROOT}`
    ]
  });

  let [serviceWorker] = context.serviceWorkers();
  if (!serviceWorker) {
    serviceWorker = await context.waitForEvent("serviceworker", { timeout: 15000 });
  }
  const extensionId = serviceWorker.url().split("/")[2];

  return {
    context,
    serviceWorker,
    extensionId,
    cleanup: async () => {
      await context.close();
      fs.rmSync(userDataDir, { recursive: true, force: true });
    }
  };
}

test.describe("Tab Group Sweeper — MV3 E2E, Security & WCAG 2.2 AA Suite", () => {
  test("1. Regular User Default UX: zero terminal commands on load, WCAG 2.2 AA & AXTree", async () => {
    const env = await launchExtensionContext();
    try {
      const page = await env.context.newPage();
      await page.goto(`chrome-extension://${env.extensionId}/app.html?view=tab`);

      await expect(page.getByRole("heading", { name: "Tab Group Sweeper", level: 1 })).toBeVisible();

      // Regular Chrome Web Store user sees clean browser-only empty state — NO install commands or '!' tabs!
      await expect(page.getByRole("heading", { name: "No open tab groups on your strip" })).toBeVisible();
      await expect(page.getByRole("button", { name: /Start Click-Sweep Mode/i })).toBeVisible();
      await expect(page.locator("#nativeInstallCmd")).toBeHidden();
      await expect(page.locator("#sourceTablist")).toBeHidden();

      // Verify clean Blueprint 02 Accessibility Tree contract for regular users
      await expect(page.locator("main")).toMatchAriaSnapshot(`
        - main:
          - region "Search and filter controls":
            - searchbox "Search tab groups, tab titles, or URLs"
          - region "No open tab groups on your strip":
            - heading "No open tab groups on your strip" [level=2]
            - button /Start Click-Sweep Mode/
      `);

      // Zero WCAG 2.2 Level AA violations on default regular-user view
      const axeDefault = await new AxeBuilder({ page }).withTags(WCAG_22_AA_TAGS).analyze();
      expect(axeDefault.violations).toEqual([]);

      // Clicking the subtle footer opt-in opens the focus-trapped <dialog> & passes WCAG 2.2 AA
      const optInBtn = page.getByRole("button", { name: "Offline Sync Companion" });
      await optInBtn.click();
      const companionModal = page.getByRole("dialog", { name: /Offline Sync Companion/i });
      await expect(companionModal).toBeVisible();

      const axeCompanionModal = await new AxeBuilder({ page }).withTags(WCAG_22_AA_TAGS).analyze();
      expect(axeCompanionModal.violations).toEqual([]);

      await page.keyboard.press("Escape");
      await expect(companionModal).toBeHidden();
      await expect(optInBtn).toBeFocused();
    } finally {
      await env.cleanup();
    }
  });

  test("2. Real Chrome TabGroups E2E: search, inline rename/recolor, Clean Delete, Undo & WCAG 2.2 AA", async () => {
    const env = await launchExtensionContext();
    try {
      await env.serviceWorker.evaluate(async () => {
        const win = await chrome.windows.getCurrent();
        const t1 = await chrome.tabs.create({ windowId: win.id, url: "about:blank", active: false });
        const t2 = await chrome.tabs.create({ windowId: win.id, url: "about:blank", active: false });
        const g1 = await chrome.tabs.group({ tabIds: [t1.id, t2.id], createProperties: { windowId: win.id } });
        await chrome.tabGroups.update(g1, { title: "Alpha Research", color: "blue", collapsed: false });

        const t3 = await chrome.tabs.create({ windowId: win.id, url: "about:blank", active: false });
        const g2 = await chrome.tabs.group({ tabIds: [t3.id], createProperties: { windowId: win.id } });
        await chrome.tabGroups.update(g2, { title: "Stale Shopping", color: "pink", collapsed: true });
      });

      const page = await env.context.newPage();
      await page.goto(`chrome-extension://${env.extensionId}/app.html?view=popup`);

      // Regular user immediately sees their open groups without needing to switch tabs!
      await expect(page.getByText("Alpha Research")).toBeVisible();
      await expect(page.getByText("Stale Shopping")).toBeVisible();

      await page.getByRole("button", { name: "Edit group Alpha Research" }).click();
      await page.getByRole("button", { name: "Loose Tabs" }).click();

      const axeOpen = await new AxeBuilder({ page }).withTags(WCAG_22_AA_TAGS).analyze();
      expect(axeOpen.violations).toEqual([]);

      // Inline rename via keyboard Enter + recolor to green
      const renameInput = page.getByRole("textbox", { name: /Group name for Alpha Research/i });
      await renameInput.fill("Alpha Verified");
      await renameInput.press("Enter");
      await expect(page.getByText("Alpha Verified")).toBeVisible();

      await page.getByRole("button", { name: "Edit group Alpha Verified" }).click();
      await page.getByRole("button", { name: "Set group color to green" }).click();

      const updatedInBrowser = await env.serviceWorker.evaluate(async () => {
        const groups = await chrome.tabGroups.query({});
        return groups.map((g) => ({ title: g.title, color: g.color }));
      });
      expect(updatedInBrowser).toEqual(
        expect.arrayContaining([expect.objectContaining({ title: "Alpha Verified", color: "green" })])
      );

      // Keyboard '/' shortcut search filter + Escape clear
      await page.getByRole("button", { name: "All Windows" }).focus();
      await page.keyboard.press("/");
      const searchBox = page.getByRole("searchbox", { name: /Search tab groups/i });
      await expect(searchBox).toBeFocused();
      await page.keyboard.type("Shopping");
      await expect(page.getByText("Alpha Verified")).toBeHidden();
      await expect(page.getByText("Stale Shopping")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByText("Alpha Verified")).toBeVisible();

      // Clean Delete "Stale Shopping" (ungroup -> 80ms settle -> remove)
      await page.getByRole("button", { name: "Delete group Stale Shopping" }).click();
      await expect(page.getByText("Stale Shopping")).toBeHidden();

      // 1-Click Session Undo restores "Stale Shopping" with title & color intact
      await page.getByRole("button", { name: "Undo", exact: true }).click();
      await expect(page.getByText("Stale Shopping")).toBeVisible();
    } finally {
      await env.cleanup();
    }
  });

  test("3. Connected Power-User Mode: WAI-ARIA roving tabs, Saved Bar cards & <dialog> confirmation", async () => {
    const env = await launchExtensionContext();
    try {
      const page = await env.context.newPage();
      await page.goto(`chrome-extension://${env.extensionId}/app.html?view=sidepanel`);
      await expect(page.getByRole("heading", { name: "No open tab groups on your strip" })).toBeVisible();

      // Simulate connected Native Companion state -> 2-tab bar appears automatically
      await page.evaluate(() => {
        state.nativeLoading = false;
        state.nativeConnected = true;
        state.activeSource = "saved";
        state.orphanTabCount = 4;
        state.savedGroups = [
          {
            guid: "11111111-1111-4111-8111-111111111111",
            title: "Architecture Docs",
            color: "cyan",
            updatedAt: Date.now() - 3600_000,
            tabs: [{ title: "Rose Workshop", url: "https://lindsayroseryan.com/" }]
          },
          {
            guid: "22222222-2222-4222-8222-222222222222",
            title: "",
            color: "grey",
            updatedAt: Date.now() - 86400_000,
            tabs: [{ title: "Throwaway Tab", url: "https://example.com/" }]
          }
        ];
        render();
      });

      await expect(page.getByText("Architecture Docs")).toBeVisible();

      // Verify WAI-ARIA roving tablist when connected
      const savedTab = page.getByRole("tab", { name: /Saved Bar/i });
      const openTab = page.getByRole("tab", { name: /Open on Strip/i });
      await savedTab.focus();
      await page.keyboard.press("ArrowLeft");
      await expect(openTab).toBeFocused();
      await page.keyboard.press("ArrowRight");
      await expect(savedTab).toBeFocused();

      // WCAG 2.2 AA check on populated Saved Bar cards
      const axeSavedCards = await new AxeBuilder({ page }).withTags(WCAG_22_AA_TAGS).analyze();
      expect(axeSavedCards.violations).toEqual([]);

      // Quick-select "Untitled" -> open native <dialog> confirmation gate
      await page.getByRole("button", { name: "Untitled", exact: true }).click();
      const bulkPurgeBtn = page.getByRole("button", { name: "Purge (1)" });
      await bulkPurgeBtn.click();

      const dialog = page.getByRole("dialog", { name: /Confirm Bulk Purge/i });
      await expect(dialog).toBeVisible();

      const axeModal = await new AxeBuilder({ page }).withTags(WCAG_22_AA_TAGS).analyze();
      expect(axeModal.violations).toEqual([]);

      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await expect(bulkPurgeBtn).toBeFocused();
    } finally {
      await env.cleanup();
    }
  });

  test("4. Security Audit: dangerous URL neutralization & Native Host stdio input bounds", async () => {
    const env = await launchExtensionContext();
    try {
      const sanitized = await env.serviceWorker.evaluate(() => {
        return {
          js: sanitizeRestorableUrl("javascript:alert(document.domain)"),
          data: sanitizeRestorableUrl("data:text/html,<script>alert(1)</script>"),
          file: sanitizeRestorableUrl("file:///C:/Windows/win.ini"),
          https: sanitizeRestorableUrl("https://lindsayroseryan.com/blueprints")
        };
      });
      expect(sanitized.js).toBe("chrome://newtab/");
      expect(sanitized.data).toBe("chrome://newtab/");
      expect(sanitized.file).toBe("chrome://newtab/");
      expect(sanitized.https).toBe("https://lindsayroseryan.com/blueprints");
    } finally {
      await env.cleanup();
    }

    const nativeRes = await new Promise((resolve, reject) => {
      const hostPath = path.join(EXT_ROOT, "native-host", "host.js");
      const child = spawn(process.execPath, [hostPath], { stdio: ["pipe", "pipe", "pipe"] });
      let buf = Buffer.alloc(0);
      child.stdout.on("data", (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        if (buf.length >= 4 && buf.length >= 4 + buf.readUInt32LE(0)) {
          const msg = JSON.parse(buf.subarray(4, 4 + buf.readUInt32LE(0)).toString("utf8"));
          child.kill();
          resolve(msg);
        }
      });
      child.on("error", reject);

      const payload = Buffer.from(
        JSON.stringify({
          action: "SCHEDULE_BULK_PURGE",
          profile: "../../Windows/System32",
          groupGuids: ["../not-a-uuid", "javascript:alert(1)"],
          cleanOrphans: false
        }),
        "utf8"
      );
      const hdr = Buffer.alloc(4);
      hdr.writeUInt32LE(payload.length, 0);
      child.stdin.write(Buffer.concat([hdr, payload]));
    });

    expect(nativeRes.ok).toBe(false);
    expect(nativeRes.error).toMatch(/No valid saved group UUIDs/i);
  });
});
