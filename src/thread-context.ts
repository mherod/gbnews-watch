import type { VfComment } from "./viafoura";

/** Remember the public comments the poller already saw, including originals
 * older than its backfill. Context is never emitted as a new comment. */
export class ThreadContext {
  private rows = new Map<string, VfComment>();

  constructor(
    private readonly lookup: (ids: string[]) => Promise<VfComment[]>,
    private readonly capacity = 500,
  ) {}

  private remember(comment: VfComment) {
    const id = comment.content_uuid;
    this.rows.delete(id);
    if (comment.state !== "visible") return;
    this.rows.set(id, comment);
    if (this.rows.size > this.capacity) this.rows.delete(this.rows.keys().next().value!);
  }

  async prepare(observed: VfComment[], emitting: VfComment[]) {
    for (const row of observed) this.remember(row);
    const missing = new Set<string>();
    for (const reply of emitting) {
      if (reply.thread_uuid === reply.content_container_uuid) continue;
      for (const id of [reply.thread_uuid, reply.parent_uuid]) {
        if (id && !this.rows.has(id)) missing.add(id);
      }
    }
    const ids = [...missing];
    for (let i = 0; i < ids.length; i += 30) {
      const batch = ids.slice(i, i + 30);
      // Moderation or an unavailable lookup must never suppress a live reply.
      const originals = await this.lookup(batch).catch(() => []);
      for (const row of originals) if (batch.includes(row.content_uuid)) this.remember(row);
    }
  }

  forReply(reply: VfComment): VfComment[] {
    if (reply.thread_uuid === reply.content_container_uuid) return [];
    const context: VfComment[] = [];
    for (const id of new Set([reply.thread_uuid, reply.parent_uuid])) {
      const row = this.rows.get(id);
      if (!row || row.content_uuid === reply.content_uuid || row.state !== "visible") continue;
      if (row.section_uuid !== reply.section_uuid || row.content_container_uuid !== reply.content_container_uuid) continue;
      const root = id === reply.thread_uuid;
      if (row.thread_uuid !== (root ? reply.content_container_uuid : reply.thread_uuid)) continue;
      context.push(row);
    }
    return context;
  }
}
