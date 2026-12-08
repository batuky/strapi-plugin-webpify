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
