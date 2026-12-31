# Changelog

## 2.0.0 — 2026-12-31

- Rebuilt as an isolated MongoDB wire-protocol decoy with no upstream forwarding.
- Added bounded `OP_MSG` parsing, limited handshake/ping replies, command denials, and metadata-only JSONL events.
- Added loopback-first binding, explicit opt-in for non-loopback listening, connection/frame/idle limits, and safer container defaults.
- Removed legacy native and parser dependencies; added protocol and TCP integration tests.
- Added current Node.js LTS CI coverage and maintenance guidance for 2026–2027.
