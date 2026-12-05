# Changelog

All notable changes to this project are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and the project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.0] — 2026-12-05

### Added

- A dependency-free Raft implementation: terms, one vote per term, randomized
  election timeouts, the up-to-date election restriction, log matching with
  conflict truncation, and commitment by majority replication.
- A deterministic simulator with virtual time, seeded message latency, packet
  loss, crash/recover, and network partitions.
- Five fault scenarios: stable cluster, leader crash, network split, flaky
  network, and chaos monkey.
- A live browser lab: animated cluster, in-flight message interpolation, node
  inspector, event log, term timeline, playback controls and keyboard shortcuts.
- Shareable runs through `?seed=…&scenario=…`.
- Twelve tests covering election safety, leader completeness, log matching,
  state-machine safety, liveness under loss, and deterministic replay.
- Zero-dependency static dev server (`npm run serve`).
- GitHub Actions CI and automatic GitHub Pages deployment.
- Documentation: architecture notes, contributing guide, security policy, and
  code of conduct.

[Unreleased]: https://github.com/ajaybe-ops/quorum/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/ajaybe-ops/quorum/releases/tag/v0.1.0
