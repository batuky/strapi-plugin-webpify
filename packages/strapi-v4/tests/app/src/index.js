'use strict';

module.exports = {
  register({ strapi }) {
    strapi.customFields.register({
      name: 'ckeditor',
      type: 'richtext',
    });
    strapi.customFields.register({
      name: 'rich-json',
      type: 'json',
    });
  },
  bootstrap() {},
};
