import type { ProtectedFieldsSnapshot, RemoteNote } from "./types";

const MANAGED_PROPERTY_KEYS = new Set([
  "videomark_id",
  "title",
  "folder",
  "source",
  "platform",
  "language",
  "tags",
  "created",
  "updated",
]);

export interface ParsedLocalNote {
  videomarkId: string | null;
  title: string;
  folder: string;
  tags: string[];
  body: string;
  protectedFields: ProtectedFieldsSnapshot;
  extraFrontmatterLines: string[];
}

export function normalizeTimestamp(raw: string | undefined | null): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  // PocketBase emits "2026-12-14 10:00:00.000Z"; convert to ISO-8601 for Obsidian Properties.
  const isoCandidate = trimmed.includes(" ") && !trimmed.includes("T")
    ? trimmed.replace(" ", "T")
    : trimmed;
  const date = new Date(isoCandidate);
  if (Number.isNaN(date.getTime())) {
    return trimmed;
  }
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

export function timestampsEqual(a: string | undefined | null, b: string | undefined | null): boolean {
  const na = normalizeTimestamp(a);
  const nb = normalizeTimestamp(b);
  if (na === nb) return true;
  const da = Date.parse(na);
  const db = Date.parse(nb);
  if (!Number.isNaN(da) && !Number.isNaN(db)) {
    return Math.abs(da - db) <= 1000;
  }
  return false;
}

export function sanitizeObsidianTags(tags: string[] | null | undefined): string[] {
  if (!Array.isArray(tags)) return [];
  const seen = new Set<string>();
  const out: string[] = [];

  for (const raw of tags) {
    if (typeof raw !== "string") continue;
    const cleaned = raw
      .trim()
      .replace(/^#+/, "")
      .replace(/\s+/g, "-")
      .replace(/[^\p{L}\p{N}_/-]/gu, "")
      .replace(/\/+/g, "/")
      .replace(/^\/+|\/+$/g, "");

    if (!cleaned || /^\d+$/.test(cleaned)) {
      continue;
    }

    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
  }
  return out;
}

export function sanitizePathSegment(raw: string, fallback = "Untitled"): string {
  const cleaned = raw
    .replace(/[\x00-\x1f\x7f]/g, "")
    .replace(/[\\/:*?"<>|#[\]^]/g, "-")
    .replace(/\s+/g, " ")
    .replace(/^\.+|\.+$/g, "")
    .trim();

  if (!cleaned || cleaned === "." || cleaned === "..") {
    return fallback;
  }
  return cleaned.slice(0, 120).trim() || fallback;
}

export function sanitizeFolderPath(folderName: string | undefined | null): string {
  if (!folderName) return "";
  const segments = folderName
    .split(/[\\/]/)
    .map((seg) => sanitizePathSegment(seg, ""))
    .filter((seg) => seg.length > 0);
  return segments.join("/");
}

export function buildNotePath(
  rootFolder: string,
  folderName: string,
  noteTitle: string,
  organizeByFolder: boolean,
  disambiguator?: string
): string {
  const cleanRoot = sanitizeFolderPath(rootFolder) || "VideoMark";
  const cleanFolder = organizeByFolder ? sanitizeFolderPath(folderName) : "";
  const baseName = sanitizePathSegment(noteTitle, "Untitled");
  const fileName = disambiguator ? `${baseName} (${disambiguator}).md` : `${baseName}.md`;

  const parts = [cleanRoot];
  if (cleanFolder) {
    parts.push(cleanFolder);
  }
  parts.push(fileName);
  return parts.join("/");
}

export function extractFolderFromPath(
  filePath: string,
  rootFolder: string,
  organizeByFolder: boolean
): string | null {
  if (!organizeByFolder) return null;
  const cleanRoot = sanitizeFolderPath(rootFolder) || "VideoMark";
  const prefix = `${cleanRoot}/`;
  if (!filePath.startsWith(prefix)) return null;

  const rest = filePath.slice(prefix.length);
  const lastSlash = rest.lastIndexOf("/");
  if (lastSlash === -1) return "";
  return rest.slice(0, lastSlash);
}

export function renderNoteMarkdown(
  note: RemoteNote,
  extraFrontmatterLines: string[] = []
): string {
  const tags = sanitizeObsidianTags(note.tags);
  const created = normalizeTimestamp(note.created);
  const updated = normalizeTimestamp(note.updated);
  const body = normalizeLineEndings(note.markdown_content ?? "").trimEnd();

  const lines: string[] = [
    "---",
    `videomark_id: ${yamlQuote(note.id)}`,
    `title: ${yamlQuote(note.note_title || "Untitled")}`,
    `folder: ${yamlQuote(note.folder_name || "")}`,
    `source: ${yamlQuote(note.source_url || "")}`,
    `platform: ${yamlQuote(note.platform || "")}`,
    `language: ${yamlQuote(note.language || "")}`,
  ];

  if (tags.length > 0) {
    lines.push("tags:");
    for (const tag of tags) {
      lines.push(`  - ${yamlTagValue(tag)}`);
    }
  } else {
    lines.push("tags: []");
  }

  lines.push(`created: ${yamlQuote(created)}`);
  lines.push(`updated: ${yamlQuote(updated)}`);

  for (const extra of extraFrontmatterLines) {
    lines.push(extra);
  }

  lines.push("---", "");
  if (body.length > 0) {
    lines.push(body, "");
  }

  return lines.join("\n");
}

export function buildConflictCopyMarkdown(
  localRaw: string,
  videomarkId: string,
  conflictTimeIso: string
): string {
  const normalized = normalizeLineEndings(localRaw);
  const { frontmatter, body } = splitFrontmatter(normalized);

  if (frontmatter === null) {
    return [
      "---",
      `videomark_conflict_of: ${yamlQuote(videomarkId)}`,
      `conflict_saved_at: ${yamlQuote(conflictTimeIso)}`,
      "---",
      "",
      normalized.trimStart(),
    ].join("\n");
  }

  // Strip videomark_id so the conflict copy is never re-indexed or pushed back.
  const keptLines = frontmatter
    .split("\n")
    .filter((line) => !/^\s*videomark_id\s*:/.test(line));

  keptLines.unshift(`conflict_saved_at: ${yamlQuote(conflictTimeIso)}`);
  keptLines.unshift(`videomark_conflict_of: ${yamlQuote(videomarkId)}`);

  return `---\n${keptLines.join("\n")}\n---\n${body}`;
}

export function parseLocalNote(raw: string, fallbackFileBaseName: string): ParsedLocalNote {
  const normalized = normalizeLineEndings(raw);
  const { frontmatter, body } = splitFrontmatter(normalized);

  if (frontmatter === null) {
    return {
      videomarkId: null,
      title: fallbackFileBaseName,
      folder: "",
      tags: [],
      body: normalized.trim(),
      protectedFields: {
        source_url: "",
        platform: "",
        language: "",
        created: "",
      },
      extraFrontmatterLines: [],
    };
  }

  const scalar: Record<string, string> = {};
  const listValues: Record<string, string[]> = {};
  const extraLines: string[] = [];

  const fmLines = frontmatter.split("\n");
  let currentKey: string | null = null;
  let currentKeyIsExtra = false;

  for (const line of fmLines) {
    const keyMatch = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (keyMatch) {
      const key = keyMatch[1];
      const rawVal = keyMatch[2].trim();
      currentKey = key;
      currentKeyIsExtra = !MANAGED_PROPERTY_KEYS.has(key);

      if (currentKeyIsExtra) {
        extraLines.push(line);
        continue;
      }

      if (key === "tags") {
        if (rawVal === "[]") {
          listValues.tags = [];
        } else if (rawVal.startsWith("[") && rawVal.endsWith("]")) {
          listValues.tags = parseInlineYamlList(rawVal);
        } else if (rawVal.length > 0) {
          listValues.tags = [parseYamlScalar(rawVal)];
        } else {
          listValues.tags = [];
        }
      } else {
        scalar[key] = parseYamlScalar(rawVal);
      }
      continue;
    }

    if (currentKeyIsExtra) {
      extraLines.push(line);
      continue;
    }

    if (currentKey === "tags") {
      const itemMatch = line.match(/^\s*-\s+(.*)$/);
      if (itemMatch) {
        if (!listValues.tags) listValues.tags = [];
        listValues.tags.push(parseYamlScalar(itemMatch[1].trim()));
      }
    }
  }

  return {
    videomarkId: scalar.videomark_id?.trim() || null,
    title: scalar.title?.trim() || fallbackFileBaseName,
    folder: scalar.folder?.trim() || "",
    tags: sanitizeObsidianTags(listValues.tags ?? []),
    body: body.replace(/^\n+/, "").trimEnd(),
    protectedFields: {
      source_url: scalar.source?.trim() || "",
      platform: scalar.platform?.trim() || "",
      language: scalar.language?.trim() || "",
      created: normalizeTimestamp(scalar.created),
    },
    extraFrontmatterLines: extraLines,
  };
}

export function hashEditableFields(fields: {
  title: string;
  folder: string;
  tags: string[];
  body: string;
}): string {
  const canonical = JSON.stringify({
    title: fields.title.trim(),
    folder: fields.folder.trim(),
    tags: sanitizeObsidianTags(fields.tags),
    body: normalizeLineEndings(fields.body).trimEnd(),
  });
  return fnv1aHex(canonical);
}

export function hashProtectedFields(fields: ProtectedFieldsSnapshot): string {
  const canonical = JSON.stringify({
    source_url: fields.source_url.trim(),
    platform: fields.platform.trim(),
    language: fields.language.trim(),
    created: normalizeTimestamp(fields.created),
  });
  return fnv1aHex(canonical);
}

export function protectedFieldsFromRemote(note: RemoteNote): ProtectedFieldsSnapshot {
  return {
    source_url: (note.source_url || "").trim(),
    platform: (note.platform || "").trim(),
    language: (note.language || "").trim(),
    created: normalizeTimestamp(note.created),
  };
}

export function normalizeLineEndings(s: string): string {
  return s.replace(/\r\n/g, "\n");
}

function splitFrontmatter(text: string): { frontmatter: string | null; body: string } {
  if (!text.startsWith("---\n") && text !== "---") {
    return { frontmatter: null, body: text };
  }
  const endIdx = text.indexOf("\n---", 3);
  if (endIdx === -1) {
    return { frontmatter: null, body: text };
  }
  const afterDelimiter = endIdx + 4;
  if (afterDelimiter < text.length && text[afterDelimiter] !== "\n") {
    return { frontmatter: null, body: text };
  }
  const frontmatter = text.slice(4, endIdx);
  const body = text.slice(afterDelimiter).replace(/^\n/, "");
  return { frontmatter, body };
}

function yamlQuote(value: string): string {
  return JSON.stringify(value);
}

function yamlTagValue(tag: string): string {
  // Quote tags containing characters that YAML parsers could misread.
  if (/^[A-Za-z0-9_/-]+$/.test(tag)) {
    return tag;
  }
  return JSON.stringify(tag);
}

function parseYamlScalar(raw: string): string {
  if (!raw) return "";
  if (raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2) {
    try {
      const parsed = JSON.parse(raw);
      return typeof parsed === "string" ? parsed : String(parsed);
    } catch {
      return raw.slice(1, -1);
    }
  }
  if (raw.startsWith("'") && raw.endsWith("'") && raw.length >= 2) {
    return raw.slice(1, -1).replace(/''/g, "'");
  }
  return raw;
}

function parseInlineYamlList(raw: string): string[] {
  const inner = raw.slice(1, -1).trim();
  if (!inner) return [];
  return inner
    .split(",")
    .map((part) => parseYamlScalar(part.trim()))
    .filter((item) => item.length > 0);
}

// Deterministic non-cryptographic 64-bit FNV-1a hash for local dirty-state tracking.
function fnv1aHex(input: string): string {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < input.length; i++) {
    hash ^= BigInt(input.charCodeAt(i));
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, "0");
}
