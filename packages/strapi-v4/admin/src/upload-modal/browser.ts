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
  async post(path, body) {
    const base = (window as any).strapi?.backendURL ?? '';
    const token = auth.getToken();
    const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
    const isForm = typeof FormData !== 'undefined' && body instanceof FormData;
    if (!isForm) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${base}${path}`, {
      method: 'POST',
      headers,
      body: isForm ? (body as FormData) : JSON.stringify(body),
    });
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
