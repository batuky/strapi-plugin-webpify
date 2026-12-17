# Per-upload conversion choice carried inside the upload request

Strapi's upload modal (v4 and v5) has no injection zone. The plugin mounts its own strip and card badges into the modal DOM and wraps `XMLHttpRequest.send` to attach `webpify: { convert, quality }` inside each file's `fileInfo` payload; the server reads that choice during upload processing. Because the modal submits each file in its own request, the choice stays unambiguously bound to the exact file.

## Considered Options

- **Intent table** (user + filename + size, 10-minute TTL): collides on files with the same name and size, and requires an extra data model plus cleanup. Rejected.
- **Replacing Strapi's Upload button**: the most brittle option. Rejected.

## Consequences

- If Strapi changes its request shape, the choice does not reach the server and the server falls back to the configured `convertOnUpload` default (graceful degradation). If card badges cannot match, only the strip renders; if the strip cannot mount, the server default still applies.
- Non-modal uploads (REST, programmatic, Replace media) follow the server default.

## Implementation note (v4 #6, v5 #7)

`fileInfo.webpify` is dropped by Strapi's `formatFileInfo` before `image-manipulation.optimize` runs, so the server cannot read it there. The plugin wraps `upload.upload` and `upload.replace`, records `temp file path -> fileInfo.webpify` in a map for the duration of the call, and the `optimize` override looks the choice up through `file.filepath`. Consequences: the REST `/api/upload` schema strips unknown `fileInfo` keys, so REST and programmatic uploads use the configured default; per-file overrides work on the admin routes only. Replace media never converts (the file keeps its own format and the skip reason `replace` is logged).

## Amendment: Conversion options and the v5 new Media Library

The per-file payload grows from `{ convert, quality }` to `{ convert, quality, lossless, metadata, maxWidth, maxHeight }`. These are the **Conversion options** chosen in the strip's ⚙ menu, and they apply to every file in the upload. The badge still controls `convert` per file. The server validates each field on its own and falls back to the resolved setting for any field that is missing or invalid. The precedence order stays the same: replace, then choice, then excluded folder, then the default.

Strapi v5's new Media Library is the default since 5.5x. Its uploads go to `POST /upload/files`, and so do uploads from Content Manager media fields, the Blocks drop zone, and crop "save as copy". It has no pre-upload step and no injection zone. Those uploads stay excluded from interception and use server defaults, like every other non-modal upload. The upload-modal module does not attach when the new library is active.

Rejected: a detached per-browser or per-user "upload preferences" store applied to `/upload/files`. It would apply invisibly at upload time. It would override `excludedFolders`, because a choice outranks the folder rule. Roles without `plugin::webpify.read` could not reach it. And it would behave inconsistently across upload paths, since URL import bypasses XHR. Also rejected: `unstable_addRequestHeaders`, which is unstable, runs on every admin request, and blocks uploads if it throws.
