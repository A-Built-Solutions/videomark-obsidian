import { App, Notice, PluginSettingTab, Setting } from "obsidian";
import { VideoMarkApiClient, normalizeBaseUrl } from "./api";
import { DEFAULT_API_URL } from "./types";
import type VideoMarkPlugin from "./main";

export class VideoMarkSettingTab extends PluginSettingTab {
  private readonly plugin: VideoMarkPlugin;

  constructor(app: App, plugin: VideoMarkPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    new Setting(containerEl).setName("Connection").setHeading();

    new Setting(containerEl)
      .setName("Sync token")
      .setDesc(
        "Paste your 90-day sync token from VideoMark Telegram Mini App → Settings → Obsidian Sync."
      )
      .addText((text) => {
        text.inputEl.type = "password";
        text.inputEl.autocomplete = "off";
        text
          .setPlaceholder("Paste sync token")
          .setValue(this.plugin.settings.token)
          .onChange(async (value) => {
            this.plugin.settings.token = value.trim();
            await this.plugin.savePluginData();
          });
      })
      .addButton((btn) =>
        btn.setButtonText("Test").onClick(async () => {
          btn.setDisabled(true);
          try {
            const client = new VideoMarkApiClient(
              this.plugin.settings.apiUrl,
              this.plugin.settings.token
            );
            const { count } = await client.testConnection();
            new Notice(`VideoMark connected (${count} note${count === 1 ? "" : "s"} available).`);
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            new Notice(`Connection failed: ${msg}`);
          } finally {
            btn.setDisabled(false);
          }
        })
      );

    new Setting(containerEl)
      .setName("Server URL")
      .setDesc("Keep the default unless you self-host VideoMark.")
      .addText((text) =>
        text
          .setPlaceholder(DEFAULT_API_URL)
          .setValue(this.plugin.settings.apiUrl)
          .onChange(async (value) => {
            this.plugin.settings.apiUrl = normalizeBaseUrl(value) || DEFAULT_API_URL;
            await this.plugin.savePluginData();
          })
      );

    new Setting(containerEl).setName("Vault layout & sync").setHeading();

    new Setting(containerEl)
      .setName("Root folder")
      .setDesc("Vault folder where synced VideoMark notes are stored.")
      .addText((text) =>
        text
          .setPlaceholder("VideoMark")
          .setValue(this.plugin.settings.rootFolder)
          .onChange(async (value) => {
            this.plugin.settings.rootFolder = value.trim() || "VideoMark";
            await this.plugin.savePluginData();
          })
      );

    new Setting(containerEl)
      .setName("Organize into subfolders")
      .setDesc("Group notes under VideoMark/<folder_name>/<note_title>.md. Disable for a flat folder.")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.organizeByFolder).onChange(async (value) => {
          this.plugin.settings.organizeByFolder = value;
          await this.plugin.savePluginData();
        })
      );

    new Setting(containerEl)
      .setName("Two-way sync")
      .setDesc(
        "Push edits to title, folder, tags, and note body back to VideoMark. Source video links, platform, language, and created timestamps stay protected. On conflicts, the Mini App version wins and your local draft is saved as a conflict copy."
      )
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.twoWaySync).onChange(async (value) => {
          this.plugin.settings.twoWaySync = value;
          await this.plugin.savePluginData();
        })
      );

    new Setting(containerEl)
      .setName("Auto-sync interval")
      .setDesc("Automatically sync notes in the background.")
      .addDropdown((dropdown) =>
        dropdown
          .addOption("0", "Manual only")
          .addOption("5", "Every 5 minutes")
          .addOption("15", "Every 15 minutes")
          .addOption("30", "Every 30 minutes")
          .addOption("60", "Every 60 minutes")
          .setValue(String(this.plugin.settings.autoSyncIntervalMinutes))
          .onChange(async (value) => {
            this.plugin.settings.autoSyncIntervalMinutes = Number(value) || 0;
            await this.plugin.savePluginData();
            this.plugin.restartAutoSync();
          })
      );

    new Setting(containerEl)
      .setName("Sync on startup")
      .setDesc("Run an incremental sync shortly after opening the vault.")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.syncOnStartup).onChange(async (value) => {
          this.plugin.settings.syncOnStartup = value;
          await this.plugin.savePluginData();
        })
      );

    new Setting(containerEl).setName("Actions").setHeading();

    new Setting(containerEl)
      .setName("Sync now")
      .setDesc("Run an incremental two-way sync immediately.")
      .addButton((btn) =>
        btn
          .setCta()
          .setButtonText("Sync now")
          .onClick(async () => {
            btn.setDisabled(true);
            try {
              await this.plugin.syncNow(false);
              this.display();
            } finally {
              btn.setDisabled(false);
            }
          })
      );

    new Setting(containerEl)
      .setName("Force full re-sync")
      .setDesc("Re-fetch all VideoMark notes and restore any missing vault files.")
      .addButton((btn) =>
        btn.setButtonText("Full re-sync").onClick(async () => {
          btn.setDisabled(true);
          try {
            await this.plugin.syncNow(true);
            this.display();
          } finally {
            btn.setDisabled(false);
          }
        })
      );

    const statusBox = containerEl.createDiv({ cls: "videomark-status-box" });
    const lastSyncText = this.plugin.state.lastSyncedAt ?? "Never";
    const summaryText = this.plugin.state.lastSyncSummary ?? "No sync run yet";
    statusBox.createEl("div", { text: `Last synced: ${lastSyncText}` });
    statusBox.createEl("div", { text: `Result: ${summaryText}` });
  }
}
