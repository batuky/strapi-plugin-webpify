# Direct database usage migration without content lifecycles

Usage migration updates the morph table (`files_related_morphs` / `files_related_mph`) and text columns directly in the database instead of going through `entityService` or the Document Service, so content lifecycle hooks are not triggered. Performance is the primary constraint: production consumers hit OOMs and GC stalls when the service layer loads every entry along with all of its relations. To support lifecycle-dependent integrations (such as search reindexing), the list of affected entries is passed to an `afterMigrate` config hook and emitted on a Strapi event (`webpify.migrated`).

## Consequences

- Third-party plugins relying on content lifecycles will not observe migrated entries automatically; consumers must wire them through `afterMigrate` or `webpify.migrated`. This must be documented clearly in the README.
