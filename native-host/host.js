#!/usr/bin/env node
// Chrome Manifest V3 Native Messaging Stdio Host (`com.roseos.tab_group_sweeper`)
// Strict 4-byte UInt32LE length-prefixed JSON framing over stdin/stdout.

// Redirect any accidental console.log calls to stderr so stdout binary framing is never corrupted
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
        hostVersion: "1.2.0",
        profiles: profiles.map((p) => ({ id: p.id, displayName: p.displayName })),
        backupCount: backups.length,
        latestBackup: backups[0] || null
      };
    }

    case "LIST_SAVED_GROUPS": {
      const data = await readSavedGroupsFromProfile(msg.profile || "Default");
      return {
        ok: true,
        ...data
      };
    }

    case "SCHEDULE_BULK_PURGE": {
      const groupGuids = Array.isArray(msg.groupGuids) ? msg.groupGuids : [];
      const cleanOrphans = msg.cleanOrphans !== false;
      const profile = msg.profile || "Default";
      if (!groupGuids.length && !cleanOrphans) {
        return { ok: false, error: "No saved groups selected for purge." };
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
        "utf8"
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
      const match = backups.find((b) => b.id === msg.backupId) || backups[0];
      return {
        ok: true,
        backup: match || null
      };
    }

    default:
      return { ok: false, error: `Unknown native action: ${msg?.action}` };
  }
}

// Read 4-byte length-prefixed messages from stdin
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
