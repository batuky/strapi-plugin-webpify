const path = require('node:path');

// The test helper sets DATABASE_FILENAME to a throwaway file per boot.
module.exports = () => ({
  connection: {
    client: 'sqlite',
    connection: {
      filename: process.env.DATABASE_FILENAME || path.join(process.cwd(), '.tmp', 'data.db'),
    },
    pool: {
      afterCreate(conn, done) {
        try {
          conn.pragma('journal_mode = WAL');
          conn.pragma('busy_timeout = 5000');
        } catch {
          // ignore if not better-sqlite3
        }
        done(null, conn);
      },
    },
    useNullAsDefault: true,
  },
});
