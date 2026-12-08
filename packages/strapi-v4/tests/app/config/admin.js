module.exports = () => ({
  auth: { secret: 'test-admin-secret' },
  apiToken: { salt: 'test-api-salt' },
  transfer: { token: { salt: 'test-transfer-salt' } },
  serveAdminPanel: false,
  autoOpen: false,
});
