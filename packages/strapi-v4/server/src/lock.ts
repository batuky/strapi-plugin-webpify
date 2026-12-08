import type { JobLock } from '@strapi-plugin-webpify/core';
import { JOB_UID, LOCK_UID } from './content-types';

export interface DbLockOptions {
  lockName?: string;
  owner: string;
  jobId: number;
  ttlMs: number;
  heartbeatMs: number;
  isShuttingDown: () => boolean;
}

const ensured = new WeakSet<object>();

async function ensureLockIndex(strapi: any, table: string, nameCol: string): Promise<void> {
  if (ensured.has(strapi)) return;
  try {
    await strapi.db.connection.raw(`CREATE UNIQUE INDEX IF NOT EXISTS webpify_locks_name_uq ON ${table} (${nameCol})`);
  } catch {
    // Index may already exist or dialect syntax differs; unique constraint on schema is the primary guard.
  }
  ensured.add(strapi);
}

/**
 * Multi-pod DB lock with periodic heartbeat renewal and TTL expiry takeover (ADR 0005).
 * Uses atomic UPDATE-or-INSERT on the plugin's `webpify_locks` table so no Redis is needed.
 */
export function createDbLock(strapi: any, opts: DbLockOptions): JobLock & { stopHeartbeat(): void } {
  const lockName = opts.lockName ?? 'bulk-job';
  let heartbeat: ReturnType<typeof setInterval> | null = null;
  let held = false;

  const meta = () => {
    const m = strapi.db.metadata.get(LOCK_UID);
    const col = (attr: string, fallback: string) => m.attributes[attr]?.columnName ?? fallback;
    return {
      table: m.tableName as string,
      nameCol: col('name', 'name'),
      ownerCol: col('owner', 'owner'),
      jobIdCol: col('jobId', 'job_id'),
      expiresCol: col('expiresAt', 'expires_at'),
    };
  };

  const stopHeartbeat = () => {
    if (heartbeat) {
      clearInterval(heartbeat);
      heartbeat = null;
    }
  };

  const renew = async () => {
    if (!held || opts.isShuttingDown()) {
      stopHeartbeat();
      return;
    }
    try {
      const { table, nameCol, ownerCol, expiresCol } = meta();
      const updated = await strapi.db
        .connection(table)
        .where({ [nameCol]: lockName, [ownerCol]: opts.owner })
        .update({ [expiresCol]: Date.now() + opts.ttlMs });
      if (!updated) {
        held = false;
        stopHeartbeat();
      }
    } catch {
      // DB may have closed during shutdown; stop renewing.
      stopHeartbeat();
    }
  };

  return {
    stopHeartbeat,
    async acquire(): Promise<boolean> {
      if (opts.isShuttingDown()) return false;
      const { table, nameCol, ownerCol, jobIdCol, expiresCol } = meta();
      await ensureLockIndex(strapi, table, nameCol);
      const knex = strapi.db.connection;
      const now = Date.now();
      const expiresAt = now + opts.ttlMs;

      const updated = await knex(table)
        .where({ [nameCol]: lockName })
        .andWhere((qb: any) => qb.where(expiresCol, '<=', now).orWhere(ownerCol, opts.owner))
        .update({ [ownerCol]: opts.owner, [jobIdCol]: opts.jobId, [expiresCol]: expiresAt });

      let acquired = updated > 0;
      if (!acquired) {
        try {
          await knex(table).insert({
            [nameCol]: lockName,
            [ownerCol]: opts.owner,
            [jobIdCol]: opts.jobId,
            [expiresCol]: expiresAt,
          });
          acquired = true;
        } catch {
          // Unique constraint violation on `name`: another pod holds a live lock.
          acquired = false;
        }
      }

      if (!acquired) return false;
      held = true;
      await strapi.db.query(JOB_UID).update({ where: { id: opts.jobId }, data: { owner: opts.owner } });
      heartbeat = setInterval(() => {
        void renew();
      }, Math.max(50, opts.heartbeatMs));
      heartbeat.unref?.();
      return true;
    },

    async release(): Promise<void> {
      stopHeartbeat();
      if (!held) return;
      held = false;
      // On process shutdown (simulated pod death), leave the lock row so another pod takes over after TTL.
      if (opts.isShuttingDown()) return;
      try {
        const { table, nameCol, ownerCol } = meta();
        await strapi.db.connection(table).where({ [nameCol]: lockName, [ownerCol]: opts.owner }).del();
      } catch {
        // Ignore errors if DB is already closing.
      }
    },
  };
}
