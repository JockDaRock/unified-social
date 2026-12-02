import { useSyncExternalStore } from "react";
import {
  EXAMPLE_INBOX_POSTS,
  EXAMPLE_POSTS,
  EXAMPLE_THREADS,
} from "@unified-social/core/example-data";

/**
 * In-memory store for Example data mode. Mutations (dragging cards, "sending" replies) only
 * change this copy in the browser tab; nothing is sent to the API, so example data can never
 * mix with real data. It resets when demo mode is turned off or the page reloads.
 */
const fresh = () => ({
  posts: EXAMPLE_POSTS.map((p) => ({ ...p, platforms: [...p.platforms] })),
  // Posts first; comments and replies link to them with postId / parentId.
  threads: [...EXAMPLE_INBOX_POSTS, ...EXAMPLE_THREADS].map((t) => ({ ...t })),
  sent: {},
  queued: {},
  kanbanIdeas: {},
});
let state = fresh();
const subs = new Set();
const emit = () => subs.forEach((f) => f());

export const demoStore = {
  get: () => state,
  set(fn) {
    state = { ...state, ...fn(state) };
    emit();
  },
  reset() {
    state = fresh();
    emit();
  },
  subscribe(f) {
    subs.add(f);
    return () => subs.delete(f);
  },
};

export const useDemo = () =>
  useSyncExternalStore(demoStore.subscribe, demoStore.get, demoStore.get);
