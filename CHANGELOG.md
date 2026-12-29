# Changelog

## 0.1.0

- Initial release: Base event polling with Postgres storage, cursor checkpointing, duplicate suppression and the read API (`/health`, `/pieces/:tokenId`, `/sales`, `/listings`).
- Creator address validation on `/sales`.
- Cursor and error-path tests (failed `getLogs`, cursor ahead of head, start block ahead of head).
