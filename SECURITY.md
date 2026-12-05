# Security policy

## Supported versions

QUORUM is a demonstration project. Only the latest `0.1.x` line receives fixes.

| Version | Supported |
| --- | --- |
| 0.1.x | ✅ |
| < 0.1 | ❌ |

## Reporting a vulnerability

Please **do not open a public issue** for security problems.

Use GitHub's private vulnerability reporting:

1. Open the repository's **Security** tab.
2. Choose **Report a vulnerability**.
3. Include reproduction steps, affected files and the impact you foresee.

You can expect an acknowledgement within a few days and a fix or a documented
decision in the same thread. Credit is given in the release notes unless you
prefer to stay anonymous.

## Scope

QUORUM runs entirely in the browser (or in Node for the simulator). It has no
server component, no accounts, no database and no secrets.

In scope:

- Cross-site scripting through rendered state or log messages.
- Path traversal in the local development server (`scripts/serve.mjs`).
- Denial of service that can be triggered by a crafted URL (for example a
  scenario/seed combination that hangs the tab).
- Supply-chain issues in GitHub Actions workflows.

Out of scope:

- The simulator producing a "wrong" result for a deliberately malformed seed.
- Reports that the project is not suitable for production consensus — that is
  documented in the README and [ARCHITECTURE.md](docs/ARCHITECTURE.md).
- Rate limiting or authentication, which do not exist by design.

## Safe harbour

Research performed in good faith, on your own deployment, without accessing
other people's data, is welcome. Please give us a reasonable window to fix the
issue before publishing details.
