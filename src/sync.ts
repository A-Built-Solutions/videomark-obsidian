import { ApiConflictError, type VideoMarkClient } from "./errors";
import {
  buildConflictCopyMarkdown,
  buildNotePath,
  extractFolderFromPath,
  hashEditableFields,
  hashProtectedFields,
  normalizeTimestamp,
  parseLocalNote,
  protectedFieldsFromRemote,
  renderNoteMarkdown,
  sanitizeFolderPath,
  sanitizePathSegment,
  timestampsEqual,
  type ParsedLocalNote,
} from "./markdown";
import type {
  RemoteNote,
  SyncState,
  SyncStats,
  SyncedNoteState,
  VideoMarkSettings,
} from "./types";

export interface VaultFileEntry {
  path: string;
  basename: string;
}

export interface VaultAdapter {
  listMarkdownFiles(rootFolder: string): Promise<VaultFileEntry[]>;
  exists(path: string): Promise<boolean>;
  read(path: string): Promise<string>;
  create(path: string, content: string): Promise<void>;
  modify(path: string, content: string): Promise<void>;
  rename(oldPath: string, newPath: string): Promise<void>;
  ensureFolder(folderPath: string): Promise<void>;
}

interface LocalIndexedNote {
  path: string;
  basename: string;
  raw: string;
  parsed: ParsedLocalNote;
  effectiveFolder: string;
  editableHash: string;
  protectedHash: string;
}

export interface SyncRunOptions {
  forceFull?: boolean;
  now?: Date;
}

export async function runSync(
  vault: VaultAdapter,
  client: VideoMarkClient,
  settings: VideoMarkSettings,
  state: SyncState,
  options: SyncRunOptions = {}
): Promise<SyncStats> {
  const stats: SyncStats = {
    created: 0,
    pulled: 0,
    pushed: 0,
    conflicts: 0,
    protectedReverted: 0,
    skipped: 0,
    errors: [],
  };

  const now = options.now ?? new Date();
  const forceFull = Boolean(options.forceFull);
  const rootFolder = sanitizeFolderPath(settings.rootFolder) || "VideoMark";

  await vault.ensureFolder(rootFolder);

  // 1. Index local notes carrying videomark_id under the configured root folder.
  const localFiles = await vault.listMarkdownFiles(rootFolder);
  const localById = new Map<string, LocalIndexedNote>();
  const pathOwner = new Map<string, string>();

  for (const file of localFiles) {
    const raw = await vault.read(file.path);
    const parsed = parseLocalNote(raw, file.basename);
    if (!parsed.videomarkId) {
      pathOwner.set(file.path.toLowerCase(), "__unmanaged__");
      continue;
    }

    const prev = state.syncedNotes[parsed.videomarkId];
    const folderFromPath = extractFolderFromPath(
      file.path,
      rootFolder,
      settings.organizeByFolder
    );
    const prevFolderFromPath = prev
      ? extractFolderFromPath(prev.path, rootFolder, settings.organizeByFolder)
      : null;

    // If the user dragged the note into a different subfolder in Obsidian, treat
    // that move as a folder change unless they also edited the folder property.
    let effectiveFolder = parsed.folder;
    if (
      settings.organizeByFolder &&
      folderFromPath !== null &&
      prev &&
      prevFolderFromPath !== null &&
      folderFromPath !== prevFolderFromPath &&
      parsed.folder === prevFolderFromPath
    ) {
      effectiveFolder = folderFromPath;
    }

    const editableHash = hashEditableFields({
      title: parsed.title,
      folder: effectiveFolder,
      tags: parsed.tags,
      body: parsed.body,
    });
    const protectedHash = hashProtectedFields(parsed.protectedFields);

    localById.set(parsed.videomarkId, {
      path: file.path,
      basename: file.basename,
      raw,
      parsed,
      effectiveFolder,
      editableHash,
      protectedHash,
    });
    pathOwner.set(file.path.toLowerCase(), parsed.videomarkId);
  }

  // 2. Fetch remote notes (incremental unless forceFull or first sync).
  const sinceUpdated = !forceFull && state.lastSyncedAt ? state.lastSyncedAt : undefined;
  const remoteResp = await client.fetchNotes(sinceUpdated);
  const remoteById = new Map<string, RemoteNote>();
  for (const note of remoteResp.notes) {
    remoteById.set(note.id, note);
  }

  // Reconcile every note present in remote changes OR locally dirty/tampered.
  const allIds = new Set<string>([...remoteById.keys(), ...localById.keys()]);

  for (const id of allIds) {
    const remote = remoteById.get(id);
    const local = localById.get(id);
    const prev = state.syncedNotes[id];

    try {
      if (remote && !local) {
        // Respect local file deletions on incremental sync when remote has not changed.
        if (prev && !forceFull && timestampsEqual(remote.updated, prev.updated)) {
          stats.skipped++;
          continue;
        }
        const targetPath = await resolveTargetPath(
          vault,
          pathOwner,
          rootFolder,
          remote,
          settings.organizeByFolder
        );
        await writeCanonicalNote(vault, pathOwner, state, remote, targetPath, []);
        stats.created++;
        continue;
      }

      if (!local) {
        continue;
      }

      const localEditableChanged = prev ? local.editableHash !== prev.editableHash : false;
      const localProtectedTampered = prev ? local.protectedHash !== prev.protectedHash : false;
      const remoteChanged = remote
        ? !prev || !timestampsEqual(remote.updated, prev.updated)
        : false;

      if (remote && remoteChanged && localEditableChanged) {
        // Both sides changed: Mini App wins on the canonical file; keep local edits in a conflict copy.
        await saveConflictCopy(vault, local, now);
        const targetPath = await resolveTargetPath(
          vault,
          pathOwner,
          rootFolder,
          remote,
          settings.organizeByFolder,
          local.path
        );
        await updateOrMoveCanonicalNote(
          vault,
          pathOwner,
          state,
          remote,
          local.path,
          targetPath,
          local.parsed.extraFrontmatterLines
        );
        stats.conflicts++;
        continue;
      }

      if (remote && remoteChanged) {
        const targetPath = await resolveTargetPath(
          vault,
          pathOwner,
          rootFolder,
          remote,
          settings.organizeByFolder,
          local.path
        );
        await updateOrMoveCanonicalNote(
          vault,
          pathOwner,
          state,
          remote,
          local.path,
          targetPath,
          local.parsed.extraFrontmatterLines
        );
        stats.pulled++;
        continue;
      }

      if (localEditableChanged && settings.twoWaySync) {
        try {
          const patchResp = await client.patchNote(id, {
            note_title: local.parsed.title,
            folder_name: local.effectiveFolder,
            tags: local.parsed.tags,
            markdown_content: local.parsed.body,
            expected_updated: prev?.updated,
          });
          const canonical = patchResp.note;
          const targetPath = await resolveTargetPath(
            vault,
            pathOwner,
            rootFolder,
            canonical,
            settings.organizeByFolder,
            local.path
          );
          await updateOrMoveCanonicalNote(
            vault,
            pathOwner,
            state,
            canonical,
            local.path,
            targetPath,
            local.parsed.extraFrontmatterLines
          );
          stats.pushed++;
          if (localProtectedTampered) {
            stats.protectedReverted++;
          }
        } catch (err) {
          if (err instanceof ApiConflictError) {
            await saveConflictCopy(vault, local, now);
            const canonical = err.canonicalNote;
            const targetPath = await resolveTargetPath(
              vault,
              pathOwner,
              rootFolder,
              canonical,
              settings.organizeByFolder,
              local.path
            );
            await updateOrMoveCanonicalNote(
              vault,
              pathOwner,
              state,
              canonical,
              local.path,
              targetPath,
              local.parsed.extraFrontmatterLines
            );
            stats.conflicts++;
          } else {
            const msg = err instanceof Error ? err.message : String(err);
            stats.errors.push(`${local.parsed.title}: ${msg}`);
          }
        }
        continue;
      }

      if (localProtectedTampered && prev?.protectedFields) {
        // User edited only a protected field (e.g., source video URL); restore canonical metadata.
        const restoredNote: RemoteNote = {
          id,
          note_title: local.parsed.title,
          folder_name: local.effectiveFolder,
          tags: local.parsed.tags,
          markdown_content: local.parsed.body,
          source_url: prev.protectedFields.source_url,
          platform: prev.protectedFields.platform,
          language: prev.protectedFields.language,
          created: prev.protectedFields.created,
          updated: prev.updated,
        };
        const content = renderNoteMarkdown(restoredNote, local.parsed.extraFrontmatterLines);
        await vault.modify(local.path, content);
        state.syncedNotes[id] = buildSyncedState(restoredNote, local.path);
        stats.protectedReverted++;
        continue;
      }

      // If this note was synced before state existed (e.g. fresh device with existing vault),
      // seed its baseline when remote matches.
      if (remote && !prev) {
        state.syncedNotes[id] = buildSyncedState(remote, local.path);
      }

      stats.skipped++;
    } catch (err) {
      const label = remote?.note_title || local?.parsed.title || id;
      const msg = err instanceof Error ? err.message : String(err);
      stats.errors.push(`${label}: ${msg}`);
    }
  }

  state.lastSyncedAt = remoteResp.server_time
    ? normalizeTimestamp(remoteResp.server_time)
    : now.toISOString().replace(/\.\d{3}Z$/, "Z");
  state.lastSyncSummary = formatSyncSummary(stats);

  return stats;
}

export function formatSyncSummary(stats: SyncStats): string {
  const parts: string[] = [];
  if (stats.created > 0) parts.push(`${stats.created} new`);
  if (stats.pulled > 0) parts.push(`${stats.pulled} updated`);
  if (stats.pushed > 0) parts.push(`${stats.pushed} pushed`);
  if (stats.conflicts > 0) parts.push(`${stats.conflicts} conflict${stats.conflicts === 1 ? "" : "s"}`);
  if (stats.protectedReverted > 0) {
    parts.push(`${stats.protectedReverted} protected link${stats.protectedReverted === 1 ? "" : "s"} restored`);
  }
  if (stats.errors.length > 0) {
    parts.push(`${stats.errors.length} error${stats.errors.length === 1 ? "" : "s"}`);
  }
  if (parts.length === 0) {
    return "Up to date";
  }
  return parts.join(", ");
}

async function resolveTargetPath(
  vault: VaultAdapter,
  pathOwner: Map<string, string>,
  rootFolder: string,
  note: RemoteNote,
  organizeByFolder: boolean,
  currentPath?: string
): Promise<string> {
  const primary = buildNotePath(
    rootFolder,
    note.folder_name,
    note.note_title,
    organizeByFolder
  );
  if (await isPathAvailableForNote(vault, pathOwner, primary, note.id, currentPath)) {
    return primary;
  }
  const shortId = sanitizePathSegment(note.id.slice(0, 6), "note");
  return buildNotePath(
    rootFolder,
    note.folder_name,
    note.note_title,
    organizeByFolder,
    shortId
  );
}

async function isPathAvailableForNote(
  vault: VaultAdapter,
  pathOwner: Map<string, string>,
  candidate: string,
  noteId: string,
  currentPath?: string
): Promise<boolean> {
  const lower = candidate.toLowerCase();
  if (currentPath && currentPath.toLowerCase() === lower) {
    return true;
  }
  const owner = pathOwner.get(lower);
  if (owner && owner !== noteId) {
    return false;
  }
  if (owner === noteId) {
    return true;
  }
  return !(await vault.exists(candidate));
}

async function writeCanonicalNote(
  vault: VaultAdapter,
  pathOwner: Map<string, string>,
  state: SyncState,
  note: RemoteNote,
  targetPath: string,
  extraLines: string[]
): Promise<void> {
  await ensureParentDir(vault, targetPath);
  const content = renderNoteMarkdown(note, extraLines);
  if (await vault.exists(targetPath)) {
    await vault.modify(targetPath, content);
  } else {
    await vault.create(targetPath, content);
  }
  pathOwner.set(targetPath.toLowerCase(), note.id);
  state.syncedNotes[note.id] = buildSyncedState(note, targetPath);
}

async function updateOrMoveCanonicalNote(
  vault: VaultAdapter,
  pathOwner: Map<string, string>,
  state: SyncState,
  note: RemoteNote,
  currentPath: string,
  targetPath: string,
  extraLines: string[]
): Promise<void> {
  const content = renderNoteMarkdown(note, extraLines);
  if (currentPath.toLowerCase() !== targetPath.toLowerCase()) {
    await ensureParentDir(vault, targetPath);
    await vault.rename(currentPath, targetPath);
    pathOwner.delete(currentPath.toLowerCase());
    pathOwner.set(targetPath.toLowerCase(), note.id);
  }
  await vault.modify(targetPath, content);
  state.syncedNotes[note.id] = buildSyncedState(note, targetPath);
}

async function saveConflictCopy(
  vault: VaultAdapter,
  local: LocalIndexedNote,
  now: Date
): Promise<string> {
  const stamp = formatConflictStamp(now);
  const dir = parentDir(local.path);
  const baseName = sanitizePathSegment(local.parsed.title || local.basename, "Note");
  let conflictPath = dir
    ? `${dir}/${baseName} (Obsidian conflict ${stamp}).md`
    : `${baseName} (Obsidian conflict ${stamp}).md`;

  let suffix = 2;
  while (await vault.exists(conflictPath)) {
    conflictPath = dir
      ? `${dir}/${baseName} (Obsidian conflict ${stamp} ${suffix}).md`
      : `${baseName} (Obsidian conflict ${stamp} ${suffix}).md`;
    suffix++;
  }

  await ensureParentDir(vault, conflictPath);
  const conflictMarkdown = buildConflictCopyMarkdown(
    local.raw,
    local.parsed.videomarkId ?? "",
    now.toISOString().replace(/\.\d{3}Z$/, "Z")
  );
  await vault.create(conflictPath, conflictMarkdown);
  return conflictPath;
}

function buildSyncedState(note: RemoteNote, path: string): SyncedNoteState {
  const protectedFields = protectedFieldsFromRemote(note);
  return {
    path,
    updated: normalizeTimestamp(note.updated),
    editableHash: hashEditableFields({
      title: note.note_title || "Untitled",
      folder: note.folder_name || "",
      tags: note.tags ?? [],
      body: note.markdown_content || "",
    }),
    protectedHash: hashProtectedFields(protectedFields),
    protectedFields,
  };
}

async function ensureParentDir(vault: VaultAdapter, filePath: string): Promise<void> {
  const dir = parentDir(filePath);
  if (dir) {
    await vault.ensureFolder(dir);
  }
}

function parentDir(filePath: string): string {
  const idx = filePath.lastIndexOf("/");
  return idx === -1 ? "" : filePath.slice(0, idx);
}

function formatConflictStamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ${pad(date.getUTCHours())}-${pad(date.getUTCMinutes())}`;
}
