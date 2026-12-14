import type { RemoteNote, SyncGetResponse, SyncPatchRequest, SyncPatchResponse } from "./types";

export class ApiAuthError extends Error {
  constructor(
    message = "Invalid or expired sync token. Generate a new token in VideoMark Mini App Settings."
  ) {
    super(message);
    this.name = "ApiAuthError";
  }
}

export class ApiConflictError extends Error {
  readonly canonicalNote: RemoteNote;

  constructor(note: RemoteNote, message = "Note was updated more recently in VideoMark.") {
    super(message);
    this.name = "ApiConflictError";
    this.canonicalNote = note;
  }
}

export class ApiValidationError extends Error {
  readonly code: string;

  constructor(message: string, code = "invalid_payload") {
    super(message);
    this.name = "ApiValidationError";
    this.code = code;
  }
}

export interface VideoMarkClient {
  fetchNotes(sinceUpdated?: string): Promise<SyncGetResponse>;
  patchNote(id: string, payload: SyncPatchRequest): Promise<SyncPatchResponse>;
  testConnection(): Promise<{ count: number }>;
}
