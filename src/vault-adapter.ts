import { App, TFile, normalizePath } from "obsidian";
import type { VaultAdapter, VaultFileEntry } from "./sync";

export function createObsidianVaultAdapter(app: App): VaultAdapter {
  return {
    async listMarkdownFiles(rootFolder: string): Promise<VaultFileEntry[]> {
      const normalizedRoot = normalizePath(rootFolder);
      const prefix = `${normalizedRoot}/`;
      return app.vault
        .getMarkdownFiles()
        .filter((file) => file.path.startsWith(prefix))
        .map((file) => ({ path: file.path, basename: file.basename }));
    },

    async exists(path: string): Promise<boolean> {
      return app.vault.getAbstractFileByPath(normalizePath(path)) !== null;
    },

    async read(path: string): Promise<string> {
      const file = app.vault.getAbstractFileByPath(normalizePath(path));
      if (!(file instanceof TFile)) {
        throw new Error(`File not found: ${path}`);
      }
      return app.vault.read(file);
    },

    async create(path: string, content: string): Promise<void> {
      await app.vault.create(normalizePath(path), content);
    },

    async modify(path: string, content: string): Promise<void> {
      const file = app.vault.getAbstractFileByPath(normalizePath(path));
      if (!(file instanceof TFile)) {
        throw new Error(`File not found for modify: ${path}`);
      }
      await app.vault.modify(file, content);
    },

    async rename(oldPath: string, newPath: string): Promise<void> {
      const file = app.vault.getAbstractFileByPath(normalizePath(oldPath));
      if (!(file instanceof TFile)) {
        throw new Error(`File not found for rename: ${oldPath}`);
      }
      await app.fileManager.renameFile(file, normalizePath(newPath));
    },

    async ensureFolder(folderPath: string): Promise<void> {
      const normalized = normalizePath(folderPath);
      if (!normalized) return;

      const segments = normalized.split("/");
      let current = "";
      for (const seg of segments) {
        current = current ? `${current}/${seg}` : seg;
        if (!app.vault.getAbstractFileByPath(current)) {
          await app.vault.createFolder(current);
        }
      }
    },
  };
}
