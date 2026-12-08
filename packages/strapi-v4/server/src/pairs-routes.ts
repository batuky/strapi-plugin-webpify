import { requires } from './permissions';

export const pairRoutes = [
  { method: 'GET', path: '/pairs', handler: 'pairs.list', config: requires('read') },
  { method: 'POST', path: '/pairs/delete', handler: 'pairs.deleteFiles', config: requires('convert') },
  { method: 'POST', path: '/pairs/:id/revert', handler: 'pairs.revert', config: requires('convert') },
  { method: 'POST', path: '/pairs/:id/remigrate', handler: 'pairs.remigrate', config: requires('convert') },
];
