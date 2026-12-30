#!/usr/bin/env node
// Detached Cross-Platform Offline Purge Worker (Windows, macOS, Linux):
// 1. Discovers running Chrome executable/app
// 2. Requests graceful Chrome shutdown so open tabs & session flush cleanly
// 3. Backs up Sync Data/LevelDB + writes sync_pb::EntityMetadata deletion tombstones
// 4. Immediately relaunches Chrome (--restore-last-session)

const fs = require("fs");
const path = require("path");
const { execFileSync, spawn } = require("child_process");
const { getAppDataDir, purgeGroupsInClosedProfile } = require("./leveldb-store");

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function logLine(msg) {
  try {
    const logPath = path.join(getAppDataDir(), "purge-worker.log");
    fs.appendFileSync(logPath, `[${new Date().toISOString()}] ${msg}\n`, "utf8");
  } catch {
    // Ignore log errors
  }
}

function detectChromeLauncher() {
  if (process.platform === "win32") {
    try {
      const out = execFileSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-Command",
          "(Get-Process chrome -ErrorAction SilentlyContinue | Where-Object { $_.Path } | Select-Object -First 1).Path"
        ],
        { encoding: "utf8", windowsHide: true }
      ).trim();
      if (out && fs.existsSync(out)) return { cmd: out, args: ["--restore-last-session"] };
    } catch {
      // Fallback
    }
    const candidates = [
      path.join(process.env["ProgramFiles"] || "C:\\Program Files", "Google\\Chrome\\Application\\chrome.exe"),
      path.join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "Google\\Chrome\\Application\\chrome.exe"),
      path.join(process.env.LOCALAPPDATA || "", "Google\\Chrome\\Application\\chrome.exe")
    ];
    const found = candidates.find((p) => fs.existsSync(p));
    return found ? { cmd: found, args: ["--restore-last-session"] } : null;
  }

  if (process.platform === "darwin") {
    return {
      cmd: "open",
      args: ["-a", "Google Chrome", "--args", "--restore-last-session"]
    };
  }

  // Linux
  for (const bin of ["google-chrome", "google-chrome-stable", "chromium-browser", "chromium"]) {
    try {
      const resolved = execFileSync("which", [bin], { encoding: "utf8" }).trim();
      if (resolved) return { cmd: resolved, args: ["--restore-last-session"] };
    } catch {
      // Continue
    }
  }
  return null;
}

function isChromeRunning() {
  try {
    if (process.platform === "win32") {
      const out = execFileSync(
        "powershell.exe",
        ["-NoProfile", "-Command", "if (Get-Process chrome -ErrorAction SilentlyContinue) { 'RUNNING' } else { 'STOPPED' }"],
        { encoding: "utf8", windowsHide: true }
      ).trim();
      return out === "RUNNING";
    }
    if (process.platform === "darwin") {
      execFileSync("pgrep", ["-x", "Google Chrome"], { stdio: "ignore" });
      return true;
    }
    execFileSync("pgrep", ["-f", "chrome"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

async function closeChromeGracefully() {
  await sleep(350);

  try {
    if (process.platform === "win32") {
      execFileSync("taskkill.exe", ["/IM", "chrome.exe"], { stdio: "ignore", windowsHide: true });
    } else if (process.platform === "darwin") {
      execFileSync("osascript", ["-e", 'tell application "Google Chrome" to quit'], { stdio: "ignore" });
    } else {
      execFileSync("pkill", ["-TERM", "-x", "chrome"], { stdio: "ignore" });
    }
  } catch {
    // Ignore if already closing
  }

  for (let i = 0; i < 24; i++) {
    if (!isChromeRunning()) return true;
    await sleep(300);
  }

  try {
    if (process.platform === "win32") {
      execFileSync("taskkill.exe", ["/F", "/IM", "chrome.exe"], { stdio: "ignore", windowsHide: true });
    } else if (process.platform === "darwin") {
      execFileSync("pkill", ["-9", "-x", "Google Chrome"], { stdio: "ignore" });
    } else {
      execFileSync("pkill", ["-9", "-x", "chrome"], { stdio: "ignore" });
    }
  } catch {
    // Ignore
  }
  await sleep(500);
  return !isChromeRunning();
}

async function main() {
  const jobPath = process.argv[2];
  if (!jobPath || !fs.existsSync(jobPath)) {
    logLine("Missing job file; exiting.");
    process.exit(1);
  }

  const job = JSON.parse(fs.readFileSync(jobPath, "utf8"));
  fs.rmSync(jobPath, { force: true });

  const launcher = detectChromeLauncher();
  logLine(`Starting purge job: profile=${job.profile}, groups=${job.groupGuids?.length}`);

  try {
    const closed = await closeChromeGracefully();
    logLine(`Chrome closed=${closed}; waiting 400ms for LevelDB LOCK release...`);
    await sleep(400);

    const result = await purgeGroupsInClosedProfile({
      profileId: job.profile || "Default",
      groupGuids: job.groupGuids || [],
      cleanOrphans: job.cleanOrphans !== false
    });
    logLine(`Purge succeeded: ${JSON.stringify(result)}`);
  } catch (err) {
    logLine(`Purge error: ${err?.stack || err?.message || String(err)}`);
  } finally {
    if (job.relaunch !== false && launcher) {
      logLine(`Relaunching Chrome via ${launcher.cmd}...`);
      const relaunched = spawn(launcher.cmd, launcher.args, {
        detached: true,
        stdio: "ignore"
      });
      relaunched.unref();
    }
  }
}

main();
