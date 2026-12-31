#!/usr/bin/env node
// Chrome Manifest V3 Native Messaging Stdio Host (`com.roseos.tab_group_sweeper`)
// Strict 4-byte UInt32LE length-prefixed JSON framing over stdin/stdout with strict input bounds.

const rawStdoutWrite = process.stdout.write.bind(process.stdout);
console.log = (...args) => console.error(...args);

const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const {
  getAppDataDir,
  listChromeProfiles,
  readSavedGroupsFromProfile,
  listBackups
} = require("./leveldb-store");

const MAX_MESSAGE_BYTES = 1024 * 1024; // 1 MB hard cap on incoming stdio frames
const SAFE_PROFILE_REGEX = /^(Default|Profile \d{1,4})$/;
const SAFE_UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function sanitizeProfileId(input) {
  const str = String(input || "Default").trim();
  return SAFE_PROFILE_REGEX.test(str) ? str : "Default";
}

function sanitizeUuidList(list) {
  if (!Array.isArray(list)) return [];
  return list
    .map((item) => String(item || "").trim())
    .filter((item) => SAFE_UUID_REGEX.test(item))
    .slice(0, 5000);
}

function sendNativeResponse(payload) {
  const jsonBytes = Buffer.from(JSON.stringify(payload), "utf8");
  const header = Buffer.alloc(4);
  header.writeUInt32LE(jsonBytes.length, 0);
  rawStdoutWrite(Buffer.concat([header, jsonBytes]));
}

async function handleMessage(msg) {
  switch (msg?.action) {
    case "PING": {
      const profiles = listChromeProfiles();
      const backups = listBackups();
      return {
        ok: true,
        hostVersion: "1.2.2",
        profiles: profiles.map((p) => ({ id: p.id, displayName: p.displayName })),
        backupCount: backups.length,
        latestBackup: backups[0] || null
      };
    }

    case "LIST_SAVED_GROUPS": {
      const profile = sanitizeProfileId(msg.profile);
      const data = await readSavedGroupsFromProfile(profile);
      return {
        ok: true,
        ...data
      };
    }

    case "SCHEDULE_BULK_PURGE": {
      const profile = sanitizeProfileId(msg.profile);
      const groupGuids = sanitizeUuidList(msg.groupGuids);
      const cleanOrphans = msg.cleanOrphans !== false;
      if (!groupGuids.length && !cleanOrphans) {
        return { ok: false, error: "No valid saved group UUIDs selected for purge." };
      }

      const jobPath = path.join(getAppDataDir(), `purge-job-${Date.now()}.json`);
      fs.writeFileSync(
        jobPath,
        JSON.stringify({
          profile,
          groupGuids,
          cleanOrphans,
          relaunch: msg.relaunch !== false,
          requestedAt: Date.now()
        }),
        { encoding: "utf8", mode: 0o600 }
      );

      const workerScript = path.join(__dirname, "purge-worker.js");
      const child = spawn(process.execPath, [workerScript, jobPath], {
        detached: true,
        stdio: "ignore",
        windowsHide: true
      });
      child.unref();

      return {
        ok: true,
        scheduled: true,
        targetCount: groupGuids.length
      };
    }

    case "GET_BACKUP_GROUPS": {
      const backups = listBackups();
      const match = backups.find((b) => b.id === String(msg.backupId || "")) || backups[0];
      return {
        ok: true,
        backup: match || null
      };
    }

    default:
      return { ok: false, error: `Unknown native action: ${String(msg?.action || "")}` };
  }
}

let inputBuffer = Buffer.alloc(0);

process.stdin.on("data", (chunk) => {
  inputBuffer = Buffer.concat([inputBuffer, chunk]);
  processQueue();
});

let processing = false;
async function processQueue() {
  if (processing) return;
  processing = true;
  try {
    while (inputBuffer.length >= 4) {
      const msgLen = inputBuffer.readUInt32LE(0);
      if (msgLen > MAX_MESSAGE_BYTES) {
        sendNativeResponse({ ok: false, error: "Message exceeds 1 MB limit." });
        process.exit(1);
      }
      if (inputBuffer.length < 4 + msgLen) break;

      const jsonSlice = inputBuffer.subarray(4, 4 + msgLen).toString("utf8");
      inputBuffer = inputBuffer.subarray(4 + msgLen);

      let parsed;
      try {
        parsed = JSON.parse(jsonSlice);
      } catch {
        sendNativeResponse({ ok: false, error: "Malformed JSON message" });
        continue;
      }

      try {
        const res = await handleMessage(parsed);
        sendNativeResponse(res);
      } catch (err) {
        sendNativeResponse({ ok: false, error: err?.message || String(err) });
      }
    }
  } finally {
    processing = false;
  }
}
