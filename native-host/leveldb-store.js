// Chromium Sync Data LevelDB Parser & USS Tombstone Engine for Saved Tab Groups
// Cross-platform (Windows, macOS, Linux). Reads closed Saved Tab Groups live via
// non-locking snapshot copy, and writes official sync_pb::EntityMetadata tombstones.

const fs = require("fs");
const path = require("path");
const os = require("os");
const { ClassicLevel } = require("classic-level");

const WINDOWS_EPOCH_OFFSET_MICROS = 11644473600000000n;

const PROTO_COLOR_MAP = {
  0: "grey",
  1: "grey",
  2: "blue",
  3: "red",
  4: "yellow",
  5: "green",
  6: "pink",
  7: "purple",
  8: "cyan",
  9: "orange"
};

function getAppDataDir() {
  let dir;
  if (process.platform === "win32") {
    const base = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    dir = path.join(base, "TabGroupSweeper");
  } else if (process.platform === "darwin") {
    dir = path.join(os.homedir(), "Library", "Application Support", "TabGroupSweeper");
  } else {
    const base = process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share");
    dir = path.join(base, "tab-group-sweeper");
  }
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

function getBackupsRoot() {
  const dir = path.join(getAppDataDir(), "backups");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

function getChromeUserDataDir() {
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    return path.join(localAppData, "Google", "Chrome", "User Data");
  }
  if (process.platform === "darwin") {
    return path.join(os.homedir(), "Library", "Application Support", "Google", "Chrome");
  }
  const configHome = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
  return path.join(configHome, "google-chrome");
}

function listChromeProfiles() {
  const userData = getChromeUserDataDir();
  if (!fs.existsSync(userData)) return [];

  let localStateNames = {};
  try {
    const localStatePath = path.join(userData, "Local State");
    if (fs.existsSync(localStatePath)) {
      const stateJson = JSON.parse(fs.readFileSync(localStatePath, "utf8"));
      const infoCache = stateJson?.profile?.info_cache || {};
      for (const [dirName, meta] of Object.entries(infoCache)) {
        localStateNames[dirName] = meta?.name || meta?.gaia_name || dirName;
      }
    }
  } catch {
    // Ignore Local State parse errors
  }

  const entries = fs.readdirSync(userData, { withFileTypes: true });
  const profiles = [];
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    if (e.name !== "Default" && !e.name.startsWith("Profile ")) continue;
    const ldbPath = path.join(userData, e.name, "Sync Data", "LevelDB");
    if (fs.existsSync(ldbPath)) {
      profiles.push({
        id: e.name,
        displayName: localStateNames[e.name] ? `${localStateNames[e.name]} (${e.name})` : e.name,
        ldbPath
      });
    }
  }
  profiles.sort((a, b) => (a.id === "Default" ? -1 : b.id === "Default" ? 1 : a.id.localeCompare(b.id)));
  return profiles;
}

// ============================================================================
// Minimal Zero-Dependency Protobuf Wire Decoder / Encoder
// ============================================================================

function parseProtoFields(buf) {
  const fields = [];
  let offset = 0;
  while (offset < buf.length) {
    const fieldStart = offset;
    let tag = 0n;
    let shift = 0n;
    while (offset < buf.length) {
      const b = buf[offset++];
      tag |= BigInt(b & 0x7f) << shift;
      if ((b & 0x80) === 0) break;
      shift += 7n;
    }
    const fieldNo = Number(tag >> 3n);
    const wireType = Number(tag & 7n);
    if (fieldNo <= 0) break;

    if (wireType === 0) {
      let val = 0n;
      let s = 0n;
      while (offset < buf.length) {
        const b = buf[offset++];
        val |= BigInt(b & 0x7f) << s;
        if ((b & 0x80) === 0) break;
        s += 7n;
      }
      fields.push({ fieldNo, wireType, varint: val, raw: buf.subarray(fieldStart, offset) });
    } else if (wireType === 1) {
      const end = Math.min(buf.length, offset + 8);
      fields.push({ fieldNo, wireType, raw: buf.subarray(fieldStart, end) });
      offset = end;
    } else if (wireType === 5) {
      const end = Math.min(buf.length, offset + 4);
      fields.push({ fieldNo, wireType, raw: buf.subarray(fieldStart, end) });
      offset = end;
    } else if (wireType === 2) {
      let len = 0;
      let s = 0;
      while (offset < buf.length) {
        const b = buf[offset++];
        len |= (b & 0x7f) << s;
        if ((b & 0x80) === 0) break;
        s += 7;
      }
      const end = Math.min(buf.length, offset + len);
      const sub = buf.subarray(offset, end);
      fields.push({ fieldNo, wireType, sub, raw: buf.subarray(fieldStart, end) });
      offset = end;
    } else {
      break;
    }
  }
  return fields;
}

function encodeVarint(value) {
  let v = BigInt(value);
  if (v < 0n) v = BigInt.asUintN(64, v);
  const bytes = [];
  do {
    let byte = Number(v & 0x7fn);
    v >>= 7n;
    if (v > 0n) byte |= 0x80;
    bytes.push(byte);
  } while (v > 0n);
  return Buffer.from(bytes);
}

function encodeVarintField(fieldNo, value) {
  const tag = encodeVarint((BigInt(fieldNo) << 3n) | 0n);
  const val = encodeVarint(value);
  return Buffer.concat([tag, val]);
}

function winMicrosToUnixMs(microsBigInt) {
  if (!microsBigInt || microsBigInt <= WINDOWS_EPOCH_OFFSET_MICROS) return 0;
  return Number((microsBigInt - WINDOWS_EPOCH_OFFSET_MICROS) / 1000n);
}

function buildTombstoneMetadata(mdBuffer, nowMs = Date.now()) {
  const fields = parseProtoFields(mdBuffer);
  let seq = 0n;
  let acked = 0n;
  let hasServerId = false;

  for (const f of fields) {
    if (f.fieldNo === 2 && f.sub && f.sub.length > 0) hasServerId = true;
    if (f.fieldNo === 4 && f.varint !== undefined) seq = f.varint;
    if (f.fieldNo === 5 && f.varint !== undefined) acked = f.varint;
  }

  if (!hasServerId) {
    return { shouldKeepTombstone: false, buffer: null };
  }

  const nextSeq = (seq > acked ? seq : acked) + 1n;
  const keptChunks = [];

  for (const f of fields) {
    if (f.fieldNo === 3 || f.fieldNo === 4 || f.fieldNo === 8 || f.fieldNo === 9) {
      continue;
    }
    keptChunks.push(f.raw);
  }

  keptChunks.push(encodeVarintField(3, 1n)); // is_deleted = true
  keptChunks.push(encodeVarintField(4, nextSeq)); // sequence_number = acked + 1
  keptChunks.push(encodeVarintField(8, BigInt(nowMs))); // mtime = now

  return {
    shouldKeepTombstone: true,
    buffer: Buffer.concat(keptChunks)
  };
}

// ============================================================================
// Non-Locking Snapshot Reader (Works Live While Chrome Is Running)
// ============================================================================

async function readSavedGroupsFromProfile(profileId = "Default") {
  const profiles = listChromeProfiles();
  const target = profiles.find((p) => p.id === profileId) || profiles[0];
  if (!target) {
    return {
      profile: profileId,
      profiles: [],
      groups: [],
      orphanTabCount: 0,
      orphanTabUuids: [],
      backups: listBackups()
    };
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tgs-ldb-read-"));
  try {
    for (const file of fs.readdirSync(target.ldbPath)) {
      if (file === "LOCK") continue;
      const src = path.join(target.ldbPath, file);
      try {
        if (fs.statSync(src).isFile()) {
          fs.copyFileSync(src, path.join(tmpDir, file));
        }
      } catch {
        // Skip transient compaction file
      }
    }

    const db = new ClassicLevel(tmpDir, { keyEncoding: "utf8", valueEncoding: "buffer" });
    await db.open();

    const deletedUuids = new Set();
    const rawDtEntries = [];

    for await (const [key, val] of db.iterator()) {
      if (key.startsWith("saved_tab_group-md-")) {
        const uuid = key.slice("saved_tab_group-md-".length);
        const mdFields = parseProtoFields(val);
        const isDel = mdFields.find((f) => f.fieldNo === 3);
        if (isDel && isDel.varint === 1n) {
          deletedUuids.add(uuid);
        }
      } else if (key.startsWith("saved_tab_group-dt-")) {
        const uuid = key.slice("saved_tab_group-dt-".length);
        rawDtEntries.push({ uuid, val });
      }
    }

    await db.close();

    const groupsMap = new Map();
    const allTabs = [];

    for (const { uuid, val } of rawDtEntries) {
      if (deletedUuids.has(uuid)) continue;

      const outer = parseProtoFields(val);
      const specField = outer.find((f) => f.fieldNo === 2 && f.sub);
      if (!specField) continue;

      const spec = parseProtoFields(specField.sub);
      const guidField = spec.find((f) => f.fieldNo === 1 && f.sub);
      const guid = guidField ? guidField.sub.toString("utf8") : uuid;
      const createdAt = winMicrosToUnixMs(spec.find((f) => f.fieldNo === 2)?.varint);
      const updatedAt = winMicrosToUnixMs(spec.find((f) => f.fieldNo === 3)?.varint);

      const grpField = spec.find((f) => f.fieldNo === 4 && f.sub);
      const tabField = spec.find((f) => f.fieldNo === 5 && f.sub);

      if (grpField) {
        const grpInner = parseProtoFields(grpField.sub);
        const pos1 = grpInner.find((f) => f.fieldNo === 1)?.varint;
        const titleField = grpInner.find((f) => f.fieldNo === 2 && f.sub);
        const colorEnum = Number(grpInner.find((f) => f.fieldNo === 3)?.varint ?? 1n);
        const pinnedPos = grpInner.find((f) => f.fieldNo === 4)?.varint;

        groupsMap.set(guid, {
          guid,
          title: titleField ? titleField.sub.toString("utf8") : "",
          color: PROTO_COLOR_MAP[colorEnum] || "grey",
          position: pinnedPos !== undefined ? Number(pinnedPos) : pos1 !== undefined ? Number(pos1) : 9999,
          pinned: pinnedPos !== undefined,
          createdAt,
          updatedAt,
          tabs: []
        });
      } else if (tabField) {
        const tabInner = parseProtoFields(tabField.sub);
        const parentGuidField = tabInner.find((f) => f.fieldNo === 1 && f.sub);
        const tabPos = Number(tabInner.find((f) => f.fieldNo === 2)?.varint ?? 0n);
        const urlField = tabInner.find((f) => f.fieldNo === 3 && f.sub);
        const titleField = tabInner.find((f) => f.fieldNo === 4 && f.sub);

        allTabs.push({
          guid,
          groupGuid: parentGuidField ? parentGuidField.sub.toString("utf8") : "",
          position: tabPos,
          url: urlField ? urlField.sub.toString("utf8") : "",
          title: titleField ? titleField.sub.toString("utf8") : "",
          updatedAt
        });
      }
    }

    const orphanTabUuids = [];
    for (const tab of allTabs) {
      const parent = groupsMap.get(tab.groupGuid);
      if (parent) {
        parent.tabs.push(tab);
      } else {
        orphanTabUuids.push(tab.guid);
      }
    }

    const groups = [...groupsMap.values()];
    for (const g of groups) {
      g.tabs.sort((a, b) => a.position - b.position);
    }
    groups.sort((a, b) => {
      if (a.position !== b.position) return a.position - b.position;
      return (b.updatedAt || 0) - (a.updatedAt || 0);
    });

    return {
      profile: target.id,
      profiles: profiles.map((p) => ({ id: p.id, displayName: p.displayName })),
      groups,
      orphanTabCount: orphanTabUuids.length,
      orphanTabUuids,
      backups: listBackups()
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

// ============================================================================
// Backups & Offline LevelDB Purge Executor
// ============================================================================

function listBackups() {
  const root = getBackupsRoot();
  if (!fs.existsSync(root)) return [];
  const dirs = fs
    .readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name.startsWith("backup-"))
    .map((d) => {
      const metaPath = path.join(root, d.name, "manifest.json");
      let meta = { id: d.name, createdAt: 0, profile: "Default", purgedGroups: 0 };
      if (fs.existsSync(metaPath)) {
        try {
          meta = { ...meta, ...JSON.parse(fs.readFileSync(metaPath, "utf8")) };
        } catch {
          // Ignore corrupt manifest
        }
      }
      return meta;
    });
  dirs.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  return dirs.slice(0, 10);
}

function pruneOldBackups(keep = 10) {
  const root = getBackupsRoot();
  const dirs = fs
    .readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name.startsWith("backup-"))
    .map((d) => d.name)
    .sort()
    .reverse();

  for (const oldName of dirs.slice(keep)) {
    fs.rmSync(path.join(root, oldName), { recursive: true, force: true });
  }
}

async function purgeGroupsInClosedProfile({
  profileId = "Default",
  groupGuids = [],
  cleanOrphans = true
}) {
  const profiles = listChromeProfiles();
  const target = profiles.find((p) => p.id === profileId) || profiles[0];
  if (!target) throw new Error(`Chrome profile '${profileId}' not found.`);

  const snapshot = await readSavedGroupsFromProfile(target.id);
  const targetGroupSet = new Set(groupGuids);
  const deletingGroups = snapshot.groups.filter((g) => targetGroupSet.has(g.guid));

  const targetEntityUuids = new Set();
  for (const g of deletingGroups) {
    targetEntityUuids.add(g.guid);
    for (const t of g.tabs) targetEntityUuids.add(t.guid);
  }
  if (cleanOrphans && Array.isArray(snapshot.orphanTabUuids)) {
    for (const orphanUuid of snapshot.orphanTabUuids) {
      targetEntityUuids.add(orphanUuid);
    }
  }

  if (targetEntityUuids.size === 0) {
    return { purgedGroups: 0, purgedEntities: 0, backupId: null };
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupId = `backup-${stamp}-${target.id.replace(/\s+/g, "_")}`;
  const backupDir = path.join(getBackupsRoot(), backupId);
  const rawLdbBackup = path.join(backupDir, "LevelDB");
  fs.mkdirSync(rawLdbBackup, { recursive: true });

  for (const f of fs.readdirSync(target.ldbPath)) {
    const src = path.join(target.ldbPath, f);
    if (fs.statSync(src).isFile()) {
      fs.copyFileSync(src, path.join(rawLdbBackup, f));
    }
  }

  fs.writeFileSync(
    path.join(backupDir, "manifest.json"),
    JSON.stringify(
      {
        id: backupId,
        createdAt: Date.now(),
        profile: target.id,
        purgedGroups: deletingGroups.length,
        purgedEntities: targetEntityUuids.size,
        groups: deletingGroups
      },
      null,
      2
    ),
    "utf8"
  );
  pruneOldBackups(10);

  const db = new ClassicLevel(target.ldbPath, { keyEncoding: "utf8", valueEncoding: "buffer" });
  await db.open();

  const ops = [];
  const nowMs = Date.now();
  let tombstonesWritten = 0;

  for (const uuid of targetEntityUuids) {
    const dtKey = `saved_tab_group-dt-${uuid}`;
    const mdKey = `saved_tab_group-md-${uuid}`;
    ops.push({ type: "del", key: dtKey });

    let existingMd = null;
    try {
      existingMd = await db.get(mdKey);
    } catch {
      existingMd = null;
    }

    if (existingMd) {
      const tomb = buildTombstoneMetadata(existingMd, nowMs);
      if (tomb.shouldKeepTombstone && tomb.buffer) {
        ops.push({ type: "put", key: mdKey, value: tomb.buffer });
        tombstonesWritten++;
      } else {
        ops.push({ type: "del", key: mdKey });
      }
    }
  }

  await db.batch(ops);
  await db.close();

  return {
    purgedGroups: deletingGroups.length,
    purgedEntities: targetEntityUuids.size,
    tombstonesWritten,
    backupId
  };
}

module.exports = {
  getAppDataDir,
  getBackupsRoot,
  listChromeProfiles,
  readSavedGroupsFromProfile,
  purgeGroupsInClosedProfile,
  buildTombstoneMetadata,
  parseProtoFields,
  listBackups
};
