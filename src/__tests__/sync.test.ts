import { describe, expect, it, vi } from "vitest";
import { ApiConflictError, type VideoMarkClient } from "../errors";
import {
  buildNotePath,
  parseLocalNote,
  renderNoteMarkdown,
  sanitizeObsidianTags,
} from "../markdown";
import { runSync, type VaultAdapter, type VaultFileEntry } from "../sync";
import {
  DEFAULT_SETTINGS,
  DEFAULT_SYNC_STATE,
  type RemoteNote,
  type SyncGetResponse,
  type SyncPatchRequest,
  type SyncPatchResponse,
  type SyncState,
  type VideoMarkSettings,
} from "../types";

class InMemoryVault implements VaultAdapter {
  readonly files = new Map<string, string>();
  readonly folders = new Set<string>();

  async listMarkdownFiles(rootFolder: string): Promise<VaultFileEntry[]> {
    const prefix = `${rootFolder}/`;
    const result: VaultFileEntry[] = [];
    for (const path of this.files.keys()) {
      if (path.startsWith(prefix) && path.endsWith(".md")) {
        const fileName = path.slice(path.lastIndexOf("/") + 1);
        result.push({ path, basename: fileName.slice(0, -3) });
      }
    }
    return result;
  }

  async exists(path: string): Promise<boolean> {
    return this.files.has(path);
  }

  async read(path: string): Promise<string> {
    const content = this.files.get(path);
    if (content === undefined) {
      throw new Error(`Missing file: ${path}`);
    }
    return content;
  }

  async create(path: string, content: string): Promise<void> {
    if (this.files.has(path)) {
      throw new Error(`File already exists: ${path}`);
    }
    this.files.set(path, content);
  }

  async modify(path: string, content: string): Promise<void> {
    if (!this.files.has(path)) {
      throw new Error(`Missing file for modify: ${path}`);
    }
    this.files.set(path, content);
  }

  async rename(oldPath: string, newPath: string): Promise<void> {
    const content = this.files.get(oldPath);
    if (content === undefined) {
      throw new Error(`Missing file for rename: ${oldPath}`);
    }
    this.files.delete(oldPath);
    this.files.set(newPath, content);
  }

  async ensureFolder(folderPath: string): Promise<void> {
    this.folders.add(folderPath);
  }
}

function makeNote(overrides: Partial<RemoteNote> = {}): RemoteNote {
  return {
    id: "note_123456",
    source_url: "https://www.tiktok.com/@chef/video/999",
    platform: "tiktok",
    folder_name: "Cooking",
    note_title: "Quick 10-Min Pasta",
    markdown_content: "# Quick 10-Min Pasta\n\nBoil water and cook pasta.",
    tags: ["cooking", "pasta"],
    language: "en",
    created: "2026-12-14 10:00:00.000Z",
    updated: "2026-12-14 10:00:00.000Z",
    ...overrides,
  };
}

function makeState(): SyncState {
  return { ...DEFAULT_SYNC_STATE, syncedNotes: {} };
}

function makeSettings(overrides: Partial<VideoMarkSettings> = {}): VideoMarkSettings {
  return { ...DEFAULT_SETTINGS, token: "test-token", ...overrides };
}

describe("markdown helpers", () => {
  it("sanitizes Obsidian tags including Unicode and rejects numeric-only tags", () => {
    expect(
      sanitizeObsidianTags(["#GoLang", "golang", "1984", "1984book", "рецепт/паста", "my tag"])
    ).toEqual(["GoLang", "1984book", "рецепт/паста", "my-tag"]);
  });

  it("builds safe folder and flat paths", () => {
    expect(buildNotePath("VideoMark", "Cooking/Italian", 'Best: "Pasta"?', true)).toBe(
      "VideoMark/Cooking/Italian/Best- -Pasta--.md"
    );
    expect(buildNotePath("VideoMark", "Cooking", "Pasta", false)).toBe("VideoMark/Pasta.md");
  });

  it("round-trips Properties and preserves extra custom frontmatter lines", () => {
    const note = makeNote();
    const rendered = renderNoteMarkdown(note, ['aliases:', '  - "Fast Pasta"', "rating: 5"]);
    const parsed = parseLocalNote(rendered, "Quick 10-Min Pasta");

    expect(parsed.videomarkId).toBe(note.id);
    expect(parsed.title).toBe(note.note_title);
    expect(parsed.folder).toBe(note.folder_name);
    expect(parsed.tags).toEqual(["cooking", "pasta"]);
    expect(parsed.protectedFields.source_url).toBe(note.source_url);
    expect(parsed.extraFrontmatterLines).toEqual(['aliases:', '  - "Fast Pasta"', "rating: 5"]);
  });
});

describe("runSync two-way behavior and protections", () => {
  it("creates new vault files under VideoMark/<folder>/<title>.md and preserves custom properties on pull", async () => {
    const vault = new InMemoryVault();
    const state = makeState();
    const settings = makeSettings();
    let currentRemote = makeNote();

    const client: VideoMarkClient = {
      fetchNotes: vi.fn(async (): Promise<SyncGetResponse> => ({
        notes: [currentRemote],
        count: 1,
        server_time: "2026-12-14T10:05:00Z",
      })),
      patchNote: vi.fn(),
      testConnection: vi.fn(async () => ({ count: 1 })),
    };

    const firstStats = await runSync(vault, client, settings, state);
    expect(firstStats.created).toBe(1);
    const notePath = "VideoMark/Cooking/Quick 10-Min Pasta.md";
    expect(vault.files.has(notePath)).toBe(true);

    // Add a custom Obsidian property (rating: 5) without changing VideoMark fields.
    const existing = await vault.read(notePath);
    await vault.modify(notePath, existing.replace("updated: \"2026-12-14T10:00:00Z\"\n---", "updated: \"2026-12-14T10:00:00Z\"\nrating: 5\n---"));

    // Mini App updates the note remotely.
    currentRemote = makeNote({
      markdown_content: "# Quick 10-Min Pasta\n\nUpdated from Mini App.",
      updated: "2026-12-14 10:10:00.000Z",
    });

    const secondStats = await runSync(vault, client, settings, state);
    expect(secondStats.pulled).toBe(1);
    const updatedContent = await vault.read(notePath);
    expect(updatedContent).toContain("Updated from Mini App.");
    expect(updatedContent).toContain("rating: 5");
  });

  it("pushes editable Obsidian changes while stripping and restoring tampered protected source URLs", async () => {
    const vault = new InMemoryVault();
    const state = makeState();
    const settings = makeSettings();
    const original = makeNote();

    const patchSpy = vi.fn(async (_id: string, payload: SyncPatchRequest): Promise<SyncPatchResponse> => {
      // Ensure protected fields are never included in the outgoing PATCH payload.
      expect("source_url" in (payload as unknown as Record<string, unknown>)).toBe(false);
      expect("platform" in (payload as unknown as Record<string, unknown>)).toBe(false);
      return {
        note: {
          ...original,
          note_title: payload.note_title,
          folder_name: payload.folder_name,
          tags: payload.tags,
          markdown_content: payload.markdown_content,
          updated: "2026-12-14 10:20:00.000Z",
        },
        server_time: "2026-12-14T10:20:00Z",
      };
    });

    const client: VideoMarkClient = {
      fetchNotes: vi
        .fn()
        .mockResolvedValueOnce({
          notes: [original],
          count: 1,
          server_time: "2026-12-14T10:05:00Z",
        })
        .mockResolvedValueOnce({
          notes: [],
          count: 0,
          server_time: "2026-12-14T10:20:00Z",
        }),
      patchNote: patchSpy,
      testConnection: vi.fn(async () => ({ count: 1 })),
    };

    await runSync(vault, client, settings, state);

    // User edits body AND accidentally tampers with source URL in Obsidian.
    const path = "VideoMark/Cooking/Quick 10-Min Pasta.md";
    const raw = await vault.read(path);
    const edited = raw
      .replace("https://www.tiktok.com/@chef/video/999", "https://phishing.example/evil")
      .replace("Boil water and cook pasta.", "Boil salted water and cook pasta al dente.");
    await vault.modify(path, edited);

    const stats = await runSync(vault, client, settings, state);
    expect(stats.pushed).toBe(1);
    expect(stats.protectedReverted).toBe(1);
    expect(patchSpy).toHaveBeenCalledTimes(1);

    const after = await vault.read(path);
    expect(after).toContain("Boil salted water and cook pasta al dente.");
    expect(after).toContain("https://www.tiktok.com/@chef/video/999");
    expect(after).not.toContain("phishing.example");
  });

  it("gives Mini App priority on conflicts and preserves local Obsidian edits in a conflict copy", async () => {
    const vault = new InMemoryVault();
    const state = makeState();
    const settings = makeSettings();
    const original = makeNote();
    const remoteEdited = makeNote({
      markdown_content: "# Quick 10-Min Pasta\n\nMini App authoritative edit.",
      updated: "2026-12-14 10:30:00.000Z",
    });

    const client: VideoMarkClient = {
      fetchNotes: vi
        .fn()
        .mockResolvedValueOnce({
          notes: [original],
          count: 1,
          server_time: "2026-12-14T10:05:00Z",
        })
        .mockResolvedValueOnce({
          notes: [remoteEdited],
          count: 1,
          server_time: "2026-12-14T10:35:00Z",
        }),
      patchNote: vi.fn(),
      testConnection: vi.fn(async () => ({ count: 1 })),
    };

    await runSync(vault, client, settings, state);

    const path = "VideoMark/Cooking/Quick 10-Min Pasta.md";
    const raw = await vault.read(path);
    await vault.modify(path, raw.replace("Boil water and cook pasta.", "Obsidian local draft edit."));

    const now = new Date("2026-12-14T10:35:00Z");
    const stats = await runSync(vault, client, settings, state, { now });

    expect(stats.conflicts).toBe(1);

    // Canonical file has the Mini App version.
    const canonicalContent = await vault.read(path);
    expect(canonicalContent).toContain("Mini App authoritative edit.");
    expect(canonicalContent).not.toContain("Obsidian local draft edit.");

    // Local Obsidian draft was safely saved as a conflict copy without videomark_id.
    const conflictPath = "VideoMark/Cooking/Quick 10-Min Pasta (Obsidian conflict 2026-12-14 10-35).md";
    expect(vault.files.has(conflictPath)).toBe(true);
    const conflictContent = await vault.read(conflictPath);
    expect(conflictContent).toContain("Obsidian local draft edit.");
    expect(conflictContent).toContain('videomark_conflict_of: "note_123456"');
    expect(conflictContent).not.toMatch(/^videomark_id:/m);
  });

  it("handles 409 Conflict from PATCH with Mini App priority and conflict copy", async () => {
    const vault = new InMemoryVault();
    const state = makeState();
    const settings = makeSettings();
    const original = makeNote();
    const serverWinner = makeNote({
      markdown_content: "# Quick 10-Min Pasta\n\nConcurrent Mini App edit.",
      updated: "2026-12-14 10:40:00.000Z",
    });

    const client: VideoMarkClient = {
      fetchNotes: vi
        .fn()
        .mockResolvedValueOnce({
          notes: [original],
          count: 1,
          server_time: "2026-12-14T10:05:00Z",
        })
        .mockResolvedValueOnce({
          notes: [],
          count: 0,
          server_time: "2026-12-14T10:40:00Z",
        }),
      patchNote: vi.fn(async () => {
        throw new ApiConflictError(serverWinner);
      }),
      testConnection: vi.fn(async () => ({ count: 1 })),
    };

    await runSync(vault, client, settings, state);

    const path = "VideoMark/Cooking/Quick 10-Min Pasta.md";
    const raw = await vault.read(path);
    await vault.modify(path, raw.replace("Boil water and cook pasta.", "Obsidian concurrent edit."));

    const stats = await runSync(vault, client, settings, state, {
      now: new Date("2026-12-14T10:41:00Z"),
    });

    expect(stats.conflicts).toBe(1);
    expect(await vault.read(path)).toContain("Concurrent Mini App edit.");
    const conflictPath = "VideoMark/Cooking/Quick 10-Min Pasta (Obsidian conflict 2026-12-14 10-41).md";
    expect(await vault.read(conflictPath)).toContain("Obsidian concurrent edit.");
  });

  it("restores tampered protected source URL even when editable content did not change", async () => {
    const vault = new InMemoryVault();
    const state = makeState();
    const settings = makeSettings();
    const original = makeNote();

    const client: VideoMarkClient = {
      fetchNotes: vi
        .fn()
        .mockResolvedValueOnce({
          notes: [original],
          count: 1,
          server_time: "2026-12-14T10:05:00Z",
        })
        .mockResolvedValueOnce({
          notes: [],
          count: 0,
          server_time: "2026-12-14T10:15:00Z",
        }),
      patchNote: vi.fn(),
      testConnection: vi.fn(async () => ({ count: 1 })),
    };

    await runSync(vault, client, settings, state);

    const path = "VideoMark/Cooking/Quick 10-Min Pasta.md";
    const raw = await vault.read(path);
    await vault.modify(path, raw.replace("https://www.tiktok.com/@chef/video/999", "https://bad.site"));

    const stats = await runSync(vault, client, settings, state);
    expect(stats.protectedReverted).toBe(1);
    expect(client.patchNote).not.toHaveBeenCalled();
    expect(await vault.read(path)).toContain("https://www.tiktok.com/@chef/video/999");
  });

  it("syncs folder change when user drags a note into another subfolder under VideoMark", async () => {
    const vault = new InMemoryVault();
    const state = makeState();
    const settings = makeSettings();
    const original = makeNote();

    const patchSpy = vi.fn(async (_id: string, payload: SyncPatchRequest): Promise<SyncPatchResponse> => ({
      note: {
        ...original,
        folder_name: payload.folder_name,
        updated: "2026-12-14 10:25:00.000Z",
      },
      server_time: "2026-12-14T10:25:00Z",
    }));

    const client: VideoMarkClient = {
      fetchNotes: vi
        .fn()
        .mockResolvedValueOnce({
          notes: [original],
          count: 1,
          server_time: "2026-12-14T10:05:00Z",
        })
        .mockResolvedValueOnce({
          notes: [],
          count: 0,
          server_time: "2026-12-14T10:25:00Z",
        }),
      patchNote: patchSpy,
      testConnection: vi.fn(async () => ({ count: 1 })),
    };

    await runSync(vault, client, settings, state);

    await vault.rename(
      "VideoMark/Cooking/Quick 10-Min Pasta.md",
      "VideoMark/Italian Recipes/Quick 10-Min Pasta.md"
    );

    const stats = await runSync(vault, client, settings, state);
    expect(stats.pushed).toBe(1);
    expect(patchSpy).toHaveBeenCalledWith(
      "note_123456",
      expect.objectContaining({ folder_name: "Italian Recipes" })
    );
  });
});
