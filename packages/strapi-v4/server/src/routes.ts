import { requires } from './permissions';
import { pairRoutes } from './pairs-routes';

export const adminRoutes = {
  type: 'admin',
  routes: [
    {
      method: 'GET',
      path: '/upload-defaults',
      handler: 'settings.uploadDefaults',
      config: { policies: [{ name: 'admin::hasPermissions', config: { actions: ['plugin::upload.read'] } }] },
    },
    {
      method: 'POST',
      path: '/preview',
      handler: 'preview.render',
      config: { policies: [{ name: 'admin::hasPermissions', config: { actions: ['plugin::upload.assets.create'] } }] },
    },
    { method: 'GET', path: '/settings', handler: 'settings.get', config: requires('settings') },
    { method: 'PUT', path: '/settings', handler: 'settings.update', config: requires('settings') },
    { method: 'DELETE', path: '/settings', handler: 'settings.reset', config: requires('settings') },
    { method: 'GET', path: '/candidates', handler: 'candidates.list', config: requires('read') },
    { method: 'GET', path: '/jobs', handler: 'jobs.find', config: requires('read') },
    { method: 'POST', path: '/jobs', handler: 'jobs.create', config: requires('convert') },
    { method: 'GET', path: '/jobs/:id', handler: 'jobs.findOne', config: requires('read') },
    { method: 'POST', path: '/jobs/:id/pause', handler: 'jobs.pause', config: requires('convert') },
    { method: 'POST', path: '/jobs/:id/resume', handler: 'jobs.resume', config: requires('convert') },
    { method: 'POST', path: '/jobs/:id/cancel', handler: 'jobs.cancel', config: requires('convert') },
    ...pairRoutes,
  ],
};
