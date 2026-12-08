import crypto from 'node:crypto';
import type { JobLock } from '@strapi-plugin-webpify/core';

export const LOCK_UID = 'plugin::webpify.lock';
export const DEFAULT_LOCK_NAME = 'bulk-conversion';

export interface DbJobLockOptions {
  name?: string;
  ownerId?: string;
  ttlMs: number;
  heartbeatMs: number;
  now?: () => number;
}

export interface DbJobLock extends JobLock {
  readonly ownerId: string;
  /** Stops renewing the heartbeat without releasing the lock row (used on shutdown/crash). */
  stopHeartbeat(): void;
}

const indexedConnections = new WeakSet<object>();

/**
 * Strapi v5 does not create a SQL UNIQUE index for `unique: true` on collectionType attributes.
 * Ensure a real DB-level unique index on `name` so concurrent INSERTs across pods are atomic.
 */
async function ensureUniqueIndex(strapi: any, table: string): Promise<void> {
  const knex = strapi.db.connection;
  if (indexedConnections.has(knex)) return;
  try {
    await knex.schema.alterTable(table, (t: any) => {
      t.unique(['name'], { indexName: `${table}_name_uidx` });
    });
  } catch {
    /* index already exists */
  }
  indexedConnections.add(knex);
}

/**
 * Multi-pod DB lock backed by `webpify_locks` (ADR 0005).
 *
 * Acquisition is atomic across instances sharing the same database:
 * 1. Conditional UPDATE takes over an expired row (or re-acquires our own).
 * 2. Otherwise INSERT a new row; the unique index on `name` arbitrates concurrent callers.
 *
 * While held, a periodic heartbeat extends `expires_at`. Release deletes the row only if we
 * still own it, so a stalled pod can never release another pod's takeover lock.
 */
export function createDbJobLock(strapi: any, opts: DbJobLockOptions): DbJobLock {
  const name = opts.name ?? DEFAULT_LOCK_NAME;
  const ownerId = opts.ownerId ?? crypto.randomUUID();
  const ttlMs = opts.ttlMs;
  const heartbeatMs = opts.heartbeatMs;
  const now = opts.now ?? (() => Date.now());

  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  const tableName = () => strapi.db.metadata.get(LOCK_UID).tableName as string;

  const stopHeartbeat = () => {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  };

  const startHeartbeat = () => {
    stopHeartbeat();
    heartbeatTimer = setInterval(() => {
      const ts = now();
      void strapi.db
        .connection(tableName())
        .where({ name, owner_id: ownerId })
        .update({ heartbeat_at: ts, expires_at: ts + ttlMs })
        .catch(() => {
          /* DB may be closing during shutdown */
        });
    }, heartbeatMs);
    heartbeatTimer.unref?.();
  };

  return {
    ownerId,
    stopHeartbeat,
    async acquire(): Promise<boolean> {
      const ts = now();
      const expiresAt = ts + ttlMs;
      const knex = strapi.db.connection;
      const table = tableName();
      await ensureUniqueIndex(strapi, table);

      const updated = await knex(table)
        .where({ name })
        .andWhere((qb: any) => qb.where('expires_at', '<=', ts).orWhere('owner_id', ownerId))
        .update({ owner_id: ownerId, heartbeat_at: ts, expires_at: expiresAt });

      if (updated > 0) {
        startHeartbeat();
        return true;
      }

      try {
        await knex(table).insert({
          name,
          owner_id: ownerId,
          heartbeat_at: ts,
          expires_at: expiresAt,
        });
        startHeartbeat();
        return true;
      } catch {
        // Unique constraint violation: another instance owns an unexpired lock.
        return false;
      }
    },
    async release(): Promise<void> {
      stopHeartbeat();
      try {
        await strapi.db.connection(tableName()).where({ name, owner_id: ownerId }).del();
      } catch {
        /* DB may already be closed */
      }
    },
  };
}
