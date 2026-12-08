import { getAdminView, resetAdminSettings, saveAdminSettings, validateSettings } from './settings';

export const settingsController = ({ strapi }: { strapi: any }) => ({
  async get(ctx: any) {
    ctx.body = { data: await getAdminView(strapi) };
  },
  async update(ctx: any) {
    const body = ctx.request.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) return ctx.badRequest('Body must be an object');
    const errors = validateSettings(body);
    if (errors.length) return ctx.badRequest(errors.join('; '));
    await saveAdminSettings(strapi, body);
    ctx.body = { data: await getAdminView(strapi) };
  },
  async reset(ctx: any) {
    await resetAdminSettings(strapi);
    ctx.body = { data: await getAdminView(strapi) };
  },
});
