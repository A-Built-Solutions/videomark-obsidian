import { Notice, Plugin } from "obsidian";
import { VideoMarkApiClient } from "./api";
import { VideoMarkSettingTab } from "./settings";
import { formatSyncSummary, runSync } from "./sync";
import {
  DEFAULT_SETTINGS,
  DEFAULT_SYNC_STATE,
  type PluginData,
  type SyncState,
  type VideoMarkSettings,
} from "./types";
import { createObsidianVaultAdapter } from "./vault-adapter";

export default class VideoMarkPlugin extends Plugin {
  settings: VideoMarkSettings = { ...DEFAULT_SETTINGS };
  state: SyncState = { ...DEFAULT_SYNC_STATE, syncedNotes: {} };

  private isSyncing = false;
  private autoSyncIntervalId: number | null = null;
  private statusBarEl: HTMLElement | null = null;

  async onload(): Promise<void> {
    await this.loadPluginData();

    this.addRibbonIcon("refresh-cw", "Sync VideoMark notes", () => {
      void this.syncNow(false);
    });

    this.addCommand({
      id: "sync-notes",
      name: "Sync notes now",
      callback: () => {
        void this.syncNow(false);
      },
    });

    this.addCommand({
      id: "force-full-sync",
      name: "Force full re-sync",
      callback: () => {
        void this.syncNow(true);
      },
    });

    this.statusBarEl = this.addStatusBarItem();
    this.updateStatusBar("VideoMark: idle");

    this.addSettingTab(new VideoMarkSettingTab(this.app, this));
    this.restartAutoSync();

    if (this.settings.syncOnStartup && this.settings.token) {
      this.app.workspace.onLayoutReady(() => {
        void this.syncNow(false, true);
      });
    }
  }

  onunload(): void {
    this.clearAutoSync();
  }

  restartAutoSync(): void {
    this.clearAutoSync();
    const minutes = this.settings.autoSyncIntervalMinutes;
    if (minutes > 0) {
      this.autoSyncIntervalId = this.registerInterval(
        window.setInterval(() => {
          if (this.settings.token) {
            void this.syncNow(false, true);
          }
        }, minutes * 60 * 1000)
      );
    }
  }

  async syncNow(forceFull = false, silent = false): Promise<void> {
    if (this.isSyncing) {
      if (!silent) {
        new Notice("VideoMark sync is already running.");
      }
      return;
    }
    if (!this.settings.token.trim()) {
      if (!silent) {
        new Notice("Add your VideoMark sync token in Settings → VideoMark first.");
      }
      return;
    }

    this.isSyncing = true;
    this.updateStatusBar("VideoMark: syncing…");

    try {
      const vault = createObsidianVaultAdapter(this.app);
      const client = new VideoMarkApiClient(this.settings.apiUrl, this.settings.token);
      const stats = await runSync(vault, client, this.settings, this.state, { forceFull });
      await this.savePluginData();

      const summary = formatSyncSummary(stats);
      this.updateStatusBar(`VideoMark: ${summary}`);

      if (!silent || stats.conflicts > 0 || stats.errors.length > 0) {
        new Notice(`VideoMark sync: ${summary}`);
      }
      if (stats.conflicts > 0) {
        new Notice(
          "VideoMark Mini App edits took priority on conflicted notes. Your local drafts were saved as separate conflict copies.",
          8000
        );
      }
      if (stats.protectedReverted > 0) {
        new Notice(
          "Protected VideoMark metadata (such as original video links) was restored.",
          6000
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.updateStatusBar("VideoMark: sync error");
      new Notice(`VideoMark sync failed: ${msg}`, 7000);
    } finally {
      this.isSyncing = false;
    }
  }

  async loadPluginData(): Promise<void> {
    const raw = (await this.loadData()) as Partial<PluginData> | null;
    this.settings = {
      ...DEFAULT_SETTINGS,
      ...(raw?.settings ?? {}),
    };
    this.state = {
      ...DEFAULT_SYNC_STATE,
      ...(raw?.state ?? {}),
      syncedNotes: { ...(raw?.state?.syncedNotes ?? {}) },
    };
  }

  async savePluginData(): Promise<void> {
    const payload: PluginData = {
      settings: this.settings,
      state: this.state,
    };
    await this.saveData(payload);
  }

  private clearAutoSync(): void {
    if (this.autoSyncIntervalId !== null) {
      window.clearInterval(this.autoSyncIntervalId);
      this.autoSyncIntervalId = null;
    }
  }

  private updateStatusBar(text: string): void {
    if (this.statusBarEl) {
      this.statusBarEl.setText(text);
    }
  }
}
