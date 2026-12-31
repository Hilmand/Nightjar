# Nightjar

> **Modified-version notice (2026-12-31):** This distribution has been modified. It is provided under the GNU General Public License, version 3; see [LICENSE](LICENSE) for the complete terms.

Nightjar is a small, isolated MongoDB wire-protocol decoy for authorized defensive labs. It can answer a modern `OP_MSG` handshake and a limited ping, records bounded connection/command metadata, and refuses authentication and database operations.

**It never connects to an upstream MongoDB server and never forwards client traffic. Do not treat it as a proxy, database, or production MongoDB service.**

## Safety and data handling

- The listener binds to `127.0.0.1` by default. Binding to any other address requires an explicit `ALLOW_PUBLIC_LISTEN=true` setting or `--allow-public-listen` flag.
- Only run it in an isolated environment you own or are explicitly authorized to monitor. If exposing a lab listener beyond loopback, apply network ACLs/firewall rules, monitor it, and use a dedicated disposable host or network segment.
- Events are JSON Lines written to stdout. They contain timestamps, peer IP/port, a random session identifier, command name, opcode, and frame size. Raw packets, BSON bodies, usernames, passwords, tokens, and query values are not logged.
- An optional `LOG_FILE`/`--log-file` appends the same metadata to a local file. Protect it as potentially sensitive security telemetry and define a retention period appropriate to your lab.
- `hello`/`isMaster` and `ping` receive limited replies. All other recognized commands, including authentication attempts, receive an unauthorized response. Unsupported opcodes, malformed frames, oversized messages, excess connections, and idle sockets are rejected or closed.
- The implementation has no persistence layer and does not execute commands or create, alter, or delete database data.

## Requirements

- Node.js 22 or newer, including npm. Install a supported Node.js LTS release from [nodejs.org](https://nodejs.org/en/download/) or through your operating system's trusted package manager. After installing, verify both commands are available with `node --version` and `npm --version`. Use an officially supported Active LTS or Maintenance LTS release for production. As of 2026-12-31, the official Node.js release page lists 26, 24, and 22 as LTS lines. The published schedule lists Node.js 27 as Alpha in late 2026, with its LTS promotion planned for October 2027; do not use an Alpha build in production. Check the official schedule before upgrading because schedules can change.
- Docker (optional).

The app uses only Node.js built-in modules; there are no runtime npm dependencies or native add-ons.

## Install and run locally

1. Download and extract the project ZIP, or clone the repository after publishing it to GitHub.
2. Open a terminal in the project directory—the folder containing `package.json` (named `nightjar` when using the supplied ZIP).
3. Install the locked npm dependencies and run the checks:

```sh
npm ci
npm test
```

4. Start the decoy:

```sh
npm start
```

The service listens on `127.0.0.1:27017` by default and prints JSON Lines events to the terminal. Keep that terminal open while running it; press `Ctrl+C` to stop. To view configuration options:

```sh
node index.js --help
```

Configuration is available through environment variables or the equivalent long CLI options:

| Variable | Default | Purpose |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Bind address. Non-loopback values require explicit opt-in. |
| `PORT` | `27017` | TCP listening port. |
| `MAX_CONNECTIONS` | `128` | Maximum simultaneous clients. |
| `MAX_MESSAGE_BYTES` | `1048576` | Maximum accepted wire-protocol frame size. |
| `IDLE_TIMEOUT_MS` | `30000` | Idle socket timeout. |
| `LOG_FILE` | unset | Optional append-only JSONL event log. |
| `ALLOW_PUBLIC_LISTEN` | `false` | Must be exactly `true` to bind outside loopback. |

Example for a controlled, isolated lab only:

```sh
HOST=0.0.0.0 ALLOW_PUBLIC_LISTEN=true PORT=27017 npm start
```

Binding to a non-loopback interface exposes the listener to reachable networks. Set firewall rules before enabling it; never bind to a public interface by accident.

## Docker

Build and run with the host-side port explicitly restricted to loopback:

```sh
docker build -t nightjar:local .
docker run --rm --name nightjar \
  -p 127.0.0.1:27017:27017 \
  -e HOST=0.0.0.0 \
  -e ALLOW_PUBLIC_LISTEN=true \
  nightjar:local
```

The container runs as a non-root user. The image itself does not publish the port; the run command above publishes it only on the host loopback interface. For a remote lab, change the host-side bind only after applying appropriate network controls.

With Docker Compose:

```sh
docker compose up --build
```

`compose.yaml` applies a loopback-only port binding, read-only root filesystem, dropped Linux capabilities, and resource limits.

## Protocol scope and limitations

Nightjar accepts MongoDB `OP_MSG` frames, extracts only the first BSON field name (the command name), and discards the request body. Its handshake reply is a small static compatibility profile, not a complete or faithful MongoDB server implementation. It does not negotiate compression, perform TLS, authenticate users, implement replica sets, or persist simulated data. Drivers or tools that need other behavior may disconnect; this is intentional for a minimal decoy.

The listener is designed to observe opportunistic probes and basic connection attempts, not to emulate a complete MongoDB deployment or to collect credentials. Use packet capture and network telemetry separately if authorized and appropriate; do not modify the decoy to capture secrets unless you have a clear, lawful, approved need.

## Maintenance for 2026–2027

Use a currently supported Node.js LTS line and rebuild container images regularly so base-image security fixes are incorporated. In 2027, reassess the runtime after Node.js 27 has officially entered LTS (currently planned for October 2027); do not infer support from a version number alone. Review dependency/security alerts, CI results, and firewall exposure on each deployment. The project has no runtime third-party packages, which reduces but does not eliminate operational risk.

Official references:

- [Node.js release status](https://nodejs.org/en/about/previous-releases)
- [Node.js release schedule change](https://nodejs.org/en/blog/announcements/evolving-the-nodejs-release-schedule)
- [MongoDB wire protocol](https://www.mongodb.com/docs/manual/reference/mongodb-wire-protocol/)
- [MongoDB handshake specification](https://specifications.readthedocs.io/en/latest/mongodb-handshake/handshake/)

## License

GNU General Public License version 3. See [LICENSE](LICENSE). The modified-version notice above is included to identify that this distribution has been changed.
