# Bulk conversion creates a new record and migrates usages instead of updating in place

Bulk conversion does not overwrite an existing file record in place; it creates a separate WebP copy record, migrates the Original's usages (media field relations and inline text URLs) to it, and leaves the Original unused. Users want to inspect Pairs side by side in the Media Library and decide what to delete; reverting then becomes simply moving usages back with zero risk of data loss.

## Considered Options

- **In-place update** (same file record, new file/URL): simpler and needs no usage migration, but loses the Original, cannot present Pairs, and requires external backups to revert. Rejected.

## Consequences

- Both files occupy storage until deleted; cleaning up Originals is always an explicit user action.
- Strapi v5 Content History snapshots reference files by ID; deleting an Original makes that image appear missing in older history versions.
