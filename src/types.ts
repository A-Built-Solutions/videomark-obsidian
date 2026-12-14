export interface RemoteNote {
  id: string;
  source_url: string;
  platform: string;
  folder_name: string;
  note_title: string;
  markdown_content: string;
  tags: string[] | null;
  language: string;
  created: string;
  updated: string;
}

export interface SyncGetResponse {
  notes: RemoteNote[];
  count: number;
  server_time?: string;
}

export interface SyncPatchRequest {
  note_title: string;
  folder_name: string;
  tags: string[];
  markdown_content: string;
  expected_updated?: string;
}

export interface SyncPatchResponse {
  note: RemoteNote;
  server_time?: string;
}

export interface ProtectedFieldsSnapshot {
  source_url: string;
  platform: string;
  language: string;
  created: string;
}

export interface SyncedNoteState {
  path: string;
  updated: string;
  editableHash: string;
  protectedHash: string;
  protectedFields: ProtectedFieldsSnapshot;
}

export interface VideoMarkSettings {
  apiUrl: string;
  token: string;
  rootFolder: string;
  organizeByFolder: boolean;
  twoWaySync: boolean;
  autoSyncIntervalMinutes: number;
  syncOnStartup: boolean;
}

export interface SyncState {
  lastSyncedAt: string | null;
  lastSyncSummary: string | null;
  syncedNotes: Record<string, SyncedNoteState>;
}

export interface PluginData {
  settings: VideoMarkSettings;
  state: SyncState;
}

export interface SyncStats {
  created: number;
  pulled: number;
  pushed: number;
  conflicts: number;
  protectedReverted: number;
  skipped: number;
  errors: string[];
}

export const DEFAULT_API_URL = "https://bot.videomark.online";

export const DEFAULT_SETTINGS: VideoMarkSettings = {
  apiUrl: DEFAULT_API_URL,
  token: "",
  rootFolder: "VideoMark",
  organizeByFolder: true,
  twoWaySync: true,
  autoSyncIntervalMinutes: 0,
  syncOnStartup: false,
};

export const DEFAULT_SYNC_STATE: SyncState = {
  lastSyncedAt: null,
  lastSyncSummary: null,
  syncedNotes: {},
};
