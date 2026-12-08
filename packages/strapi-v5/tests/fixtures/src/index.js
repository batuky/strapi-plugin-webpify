module.exports = {
  register({ strapi }) {
    strapi.customFields.register({
      name: 'rich-editor',
      type: 'richtext',
    });
  },
};
