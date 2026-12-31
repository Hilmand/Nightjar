# Security policy

Nightjar is intended for authorized defensive labs and has a deliberately narrow, non-forwarding protocol surface.

## Reporting a vulnerability

Do not publish exploit details or sensitive deployment data in a public issue. Use the repository host's private security reporting feature if available; otherwise contact the maintainers through a private channel associated with the repository.

Please include the affected version, runtime version, deployment mode, minimal reproduction steps, and impact. Do not include real credentials, personal data, or packet bodies containing secrets.

## Deployment guidance

- Keep the default loopback binding unless a controlled lab requires remote access.
- When non-loopback binding is necessary, require explicit opt-in and apply network ACLs/firewall rules.
- Use an isolated host or network segment; do not configure an upstream database.
- Keep the runtime on an officially supported Node.js LTS line and rebuild container images to receive base-image fixes.
- Treat event logs as potentially sensitive network telemetry; restrict access and set a retention period.
