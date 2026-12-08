import {
  createContentTypes,
  JOB_ITEM_UID,
  JOB_UID,
  LOCK_UID,
  PAIR_UID,
} from '@strapi-plugin-webpify/core';

export const contentTypes = createContentTypes();

export { JOB_ITEM_UID, JOB_UID, LOCK_UID, PAIR_UID };
export const FILE_UID = 'plugin::upload.file';
export const FOLDER_UID = 'plugin::upload.folder';
