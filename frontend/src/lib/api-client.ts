"use client";

import type { Problem } from "./types";

export class ApiError extends Error {
  constructor(public status: number, public problem: Problem) {
    super(problem.detail ?? problem.title ?? `Request failed (${status})`);
  }

  /** All messages, field errors included, for display. */
  get messages(): string[] {
    const fieldErrors = Object.values(this.problem.errors ?? {}).flat();
    return fieldErrors.length > 0 ? fieldErrors : [this.message];
  }
}

/**
 * Browser-side call through the same-origin /api rewrite. Every call carries the
 * X-Bytelog-Request header the API requires on state-changing requests (CSRF guard).
 */
export async function api<T = void>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, headers, ...rest } = init;
  const res = await fetch(path, {
    ...rest,
    credentials: "same-origin",
    headers: {
      "X-Bytelog-Request": "1",
      ...(json !== undefined ? { "Content-Type": "application/json" } : {}),
      ...headers,
    },
    body: json !== undefined ? JSON.stringify(json) : rest.body,
  });
  if (!res.ok) {
    let problem: Problem = { status: res.status };
    try {
      problem = await res.json();
    } catch {
      /* not JSON */
    }
    throw new ApiError(res.status, problem);
  }
  if (res.status === 204 || res.headers.get("content-length") === "0") return undefined as T;
  return (await res.json()) as T;
}

export async function uploadFile(file: Blob, name: string, encrypted: boolean) {
  const form = new FormData();
  form.append("file", file, name);
  // The stored file's facts: an image the server converted (HEIC → JPEG) is not the bytes that were sent.
  return api<{ id: string; name: string; contentType: string; size: number; url: string; sha256?: string; exif?: Record<string, unknown> }>(
    `/api/files${encrypted ? "?encrypted=true" : ""}`,
    { method: "POST", body: form },
  );
}
