const path = require('node:path');

// The test helper sets DATABASE_FILENAME to a throwaway file per boot.
module.exports = () => ({
  connection: {
    client: 'sqlite',
    connection: {
      filename: process.env.DATABASE_FILENAME || path.join(process.cwd(), '.tmp', 'data.db'),
    },
    useNullAsDefault: true,
  },
});
