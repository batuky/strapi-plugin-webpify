import { auth } from '@strapi/helper-plugin';
import { installUploadModal, type UploadModalApi } from './index';

/** GETs an admin-API path with the admin JWT; resolves the parsed JSON body. */
const adminApi: UploadModalApi = {
  async get(path) {
    const base = (window as any).strapi?.backendURL ?? '';
    const token = auth.getToken();
    const res = await fetch(`${base}${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    if (!res.ok) throw new Error(`${res.status} ${path}`);
    return res.json();
  },
};

const adminLocale = () => {
  try {
    return window.localStorage.getItem('strapi-admin-language') || document.documentElement.lang || 'en';
  } catch {
    return 'en';
  }
};

/** Installs the upload-modal extension in the admin; never throws. */
export function installUploadModalInAdmin(): void {
  try {
    installUploadModal({ api: adminApi, getLocale: adminLocale });
  } catch {
    /* the plugin must never break the admin: uploads then use the server default */
  }
}
