import { requestUrl } from "obsidian";
import {
  ApiAuthError,
  ApiConflictError,
  ApiValidationError,
  type VideoMarkClient,
} from "./errors";
import type {
  RemoteNote,
  SyncGetResponse,
  SyncPatchRequest,
  SyncPatchResponse,
} from "./types";

export { ApiAuthError, ApiConflictError, ApiValidationError, type VideoMarkClient };

export function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, "");
}

export class VideoMarkApiClient implements VideoMarkClient {
  private readonly baseUrl: string;
  private readonly token: string;

  constructor(apiUrl: string, token: string) {
    this.baseUrl = normalizeBaseUrl(apiUrl);
    this.token = token.trim();
  }

  async fetchNotes(sinceUpdated?: string): Promise<SyncGetResponse> {
    this.assertConfigured();
    const query = sinceUpdated
      ? `?since_updated=${encodeURIComponent(sinceUpdated)}`
      : "";
    const url = `${this.baseUrl}/api/sync/obsidian${query}`;

    const res = await requestUrl({
      url,
      method: "GET",
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: "application/json",
      },
      throw: false,
    });

    if (res.status === 401 || res.status === 403) {
      throw new ApiAuthError();
    }
    if (res.status < 200 || res.status >= 300) {
      const msg = extractErrorMessage(res.json, `Sync failed (HTTP ${res.status})`);
      throw new Error(msg);
    }

    const body = res.json as SyncGetResponse;
    return {
      notes: Array.isArray(body?.notes) ? body.notes : [],
      count: typeof body?.count === "number" ? body.count : 0,
      server_time: body?.server_time,
    };
  }

  async patchNote(id: string, payload: SyncPatchRequest): Promise<SyncPatchResponse> {
    this.assertConfigured();
    const url = `${this.baseUrl}/api/sync/obsidian/${encodeURIComponent(id)}`;

    const res = await requestUrl({
      url,
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${this.token}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(payload),
      throw: false,
    });

    if (res.status === 401 || res.status === 403) {
      throw new ApiAuthError();
    }
    if (res.status === 409) {
      const body = res.json as { note?: RemoteNote; error?: string } | null;
      if (body?.note) {
        throw new ApiConflictError(body.note, body.error);
      }
      throw new Error(extractErrorMessage(res.json, "Conflict while updating note."));
    }
    if (res.status === 400) {
      const body = res.json as { code?: string; error?: string } | null;
      throw new ApiValidationError(
        body?.error ?? "VideoMark rejected the note update.",
        body?.code ?? "invalid_payload"
      );
    }
    if (res.status === 404) {
      throw new Error("Note no longer exists in VideoMark.");
    }
    if (res.status < 200 || res.status >= 300) {
      throw new Error(extractErrorMessage(res.json, `Update failed (HTTP ${res.status})`));
    }

    return res.json as SyncPatchResponse;
  }

  async testConnection(): Promise<{ count: number }> {
    const res = await this.fetchNotes();
    return { count: res.count };
  }

  private assertConfigured(): void {
    if (!this.baseUrl) {
      throw new Error("Server URL is empty.");
    }
    if (!this.token) {
      throw new ApiAuthError("Sync token is empty. Paste your token from VideoMark Mini App Settings.");
    }
  }
}

function extractErrorMessage(json: unknown, fallback: string): string {
  if (json && typeof json === "object" && "error" in json) {
    const err = (json as { error?: unknown }).error;
    if (typeof err === "string" && err.trim().length > 0) {
      return err;
    }
  }
  return fallback;
}
