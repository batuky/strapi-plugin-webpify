import { requires } from './permissions';
import { pairRoutes } from './pairs-routes';

export const adminRoutes = {
  type: 'admin',
  routes: [
    { method: 'GET', path: '/settings', handler: 'settings.get', config: requires('settings') },
    { method: 'PUT', path: '/settings', handler: 'settings.update', config: requires('settings') },
    { method: 'DELETE', path: '/settings', handler: 'settings.reset', config: requires('settings') },
    { method: 'GET', path: '/candidates', handler: 'candidates.list', config: requires('read') },
    { method: 'POST', path: '/jobs', handler: 'jobs.create', config: requires('convert') },
    { method: 'GET', path: '/jobs/:id', handler: 'jobs.findOne', config: requires('read') },
    ...pairRoutes,
  ],
};
