import { apiRequest } from "./client";
import type { CollaborationRequest } from "./types";
export type Post = { id: string; author: string; body: string; created: string };
const room = (id: string) => "/rooms/" + encodeURIComponent(id);
export const rooms = {
  votes: (id: string) =>
    apiRequest<{ count: number; mine: boolean }>("/endorsements/" + encodeURIComponent(id)),
  vote: (id: string, on: boolean) =>
    apiRequest<void>(room(id) + "/endorse", { method: "POST", body: JSON.stringify({ on }) }),
  list: () =>
    apiRequest<CollaborationRequest[]>("/requests", {
      query: { box: "outgoing", status: "accepted" },
    }),
  changes: (id: string, after: string, signal: AbortSignal) =>
    apiRequest<Post[]>(room(id) + "/changes", { query: { after }, signal }),
  history: (id: string) => apiRequest<Post[]>(room(id)),
  send: (id: string, body: string) =>
    apiRequest<void>(room(id), { method: "POST", body: JSON.stringify({ body }) }),
  blocked: () => apiRequest<string[]>("/blocks"),
  safety: (id: string, action: "block" | "unblock" | "report", reason?: string) =>
    apiRequest<void>("/safety/" + encodeURIComponent(id), {
      method: "POST",
      body: JSON.stringify({ action, reason }),
    }),
};
