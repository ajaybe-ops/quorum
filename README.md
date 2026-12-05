<p align="center">
  <img src="assets/logo.svg" width="76" height="76" alt="QUORUM" />
</p>

<h1 align="center">QUORUM</h1>

<p align="center">
  <strong>A deterministic Raft consensus lab.</strong><br />
  Watch elections, replication, partitions, crashes and recovery — then break it yourself.
</p>

<p align="center">
  <a href="https://ajaybe-ops.github.io/quorum/"><img alt="Live demo" src="https://img.shields.io/badge/live_demo-open-22d3ee?style=flat-square" /></a>
  <a href="https://github.com/ajaybe-ops/quorum/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/ajaybe-ops/quorum/actions/workflows/ci.yml/badge.svg" /></a>
  <a href="https://github.com/ajaybe-ops/quorum/actions/workflows/pages.yml"><img alt="Deploy" src="https://github.com/ajaybe-ops/quorum/actions/workflows/pages.yml/badge.svg" /></a>
  <img alt="Tests" src="https://img.shields.io/badge/tests-12_passing-34d399?style=flat-square" />
  <img alt="Dependencies" src="https://img.shields.io/badge/dependencies-0-34d399?style=flat-square" />
  <img alt="Node" src="https://img.shields.io/badge/node-20%2B-339933?style=flat-square&logo=node.js&logoColor=white" />
  <a href="LICENSE"><img alt="MIT" src="https://img.shields.io/badge/license-MIT-a78bfa?style=flat-square" /></a>
</p>

<p align="center">
  <a href="https://ajaybe-ops.github.io/quorum/">
    <img src="assets/og.png" alt="QUORUM — a deterministic Raft consensus lab" width="900" />
  </a>
</p>

---

## Why this exists

Raft makes sense on paper — right up until a leader dies mid-replication, the network splits three ways, and the safety rules that looked obvious become very easy to get wrong.

QUORUM is a lab for that moment. It runs a **real Raft implementation** in the browser, ticks it at 10 ms, and lets you kill leaders, cut links, and step through the consequences. The canvas is a projection of the actual state machine: if the UI says `commitIndex: 7`, a majority of nodes really hold entry 7. No videos, no canned animations, no mock consensus.

It is small enough to read in an afternoon, strict enough to test, and visual enough to make the failure modes stick.

## What you can do

- **Watch an election happen.** Randomized timeouts, `RequestVote`, one vote per term, up-to-date log checks.
- **Kill the leader.** A follower notices a missing heartbeat, starts an election, and wins a majority.
- **Split the network.** Cut the leader off with a minority: it keeps accepting client writes but can never commit them. Heal the partition and watch it truncate its log and step down.
- **Drop 18% of messages** and see elections still converge, just messier.
- **Step, pause and scrub time.** The simulation is deterministic, so you can reproduce any run from its seed.
- **Inspect every node.** Term, vote, raw log, commit index, replication state — all of it is visible.
- **Append real entries.** Watch them replicate, commit by quorum, and survive a leader change.

## Quickstart

```bash
git clone https://github.com/ajaybe-ops/quorum.git
cd quorum

npm run serve      # http://localhost:4173
npm test           # 12 tests, no dependencies to install
```

There is **no build step and nothing to install**. The demo is plain ES modules; the test runner is `node --test`.

> Open `index.html` through a local server rather than `file://` — browsers block ES module imports from the filesystem.

Or skip the clone and use the **[live demo](https://ajaybe-ops.github.io/quorum/)**.

## Controls

| Control | What it does |
| --- | --- |
| `Play / Pause` | Start or freeze virtual time |
| `Step` | Advance 120 ms while paused |
| `0.5× – 4×` | Simulation speed |
| `Append entry` | Send a client command to the leader (disabled when there is no leader) |
| `Auto traffic` | Append a command every 900 ms |
| Click a node | Inspect its term, vote, log and commit index; crash or recover it |
| `Space` · `S` · `R` · `C` | Play/pause · step · restart · append |

## Scenarios

| Scenario | What it demonstrates |
| --- | --- |
| **Stable cluster** | A healthy five-node cluster electing and replicating |
| **Kill the leader** | Heartbeat timeout, election, new leader, old leader recovery |
| **Network split** | A minority leader cannot commit; the majority elects a new term; heal causes truncation and step-down |
| **Flaky network** | 18% message loss — liveness degrades, safety does not |
| **Chaos monkey** | Random crashes, recoveries and partitions every couple of seconds |

Every run is seeded. The URL carries `?seed=…&scenario=…`, so you can share an exact failure with someone else (or with a test).

## How it works

```mermaid
flowchart TD
    subgraph Browser
        UI["src/ui/app.js<br/>controls · inspector · event log"]
        Canvas["Canvas renderer<br/>nodes · packets · timeline"]
    end

    UI -->|advance time| SIM["src/sim/simulator.js<br/>virtual clock · network · faults"]
    SIM -->|tick / receive| RAFT["src/core/raft.js<br/>pure Raft state machine"]
    RAFT -->|outbox + events| SIM
    SIM -->|in-flight messages| Canvas
    SIM -->|events| UI
    SCEN["src/sim/scenarios.js"] --> SIM

    style RAFT fill:#0b1220,stroke:#22d3ee,color:#e8eefb
    style SIM fill:#0b1220,stroke:#a78bfa,color:#e8eefb
    style UI fill:#0b1220,stroke:#fbbf24,color:#e8eefb
    style Canvas fill:#0b1220,stroke:#34d399,color:#e8eefb
    style SCEN fill:#0b1220,stroke:#8ea0ba,color:#e8eefb
```

The core never reads the clock, never sends a packet and never touches the DOM. A node exposes exactly two inputs — `tick(dt)` and `receive(message)` — and queues everything it produces in `outbox` and `events`. The simulator decides when messages arrive and whether a link is up. The renderer only reads state.

That separation is what makes the whole thing testable: you can run ten simulated minutes in a few milliseconds, with no browser.

## Determinism

- Seeded `mulberry32` PRNG, with an independent stream per node.
- Fixed 10 ms virtual tick.
- Message delivery ordered by `(deliverAt, sequence)`.
- Explicit latency jitter and loss, all drawn from the seeded stream.

Same seed + same node count + same fault script ⇒ **byte-identical cluster state**. That is asserted by a test, not just claimed by the README.

## Correctness

The test suite targets the Raft safety properties directly:

| Property | Test |
| --- | --- |
| Election safety — at most one leader per term | `no term ever elects two different leaders` |
| Leader completeness — committed entries survive leader changes | `committed entries survive a leader crash and a new election` |
| Log matching — same index + term ⇒ same command | replicated prefixes checked across nodes |
| State machine safety — committed index never changes command | `no committed index ever maps to two different commands` |
| A minority cannot commit | `a leader cut off with a minority cannot commit, and steps down on heal` |
| No quorum ⇒ no progress, but no unsafe progress | `a fully partitioned cluster elects no leader and commits nothing` |
| Liveness under loss | `progress continues under a lossy network` |
| Deterministic replay | `the same seed and script replay to an identical cluster state` |
| Vote rules | stale-log denial, one vote per term |

```text
$ npm test
✔ 12 tests passed
```

**Lighthouse** on the deployed demo: Accessibility **100** · Best Practices **100** · SEO **100**.

## Use the simulator as a library

The core is plain ES modules with no browser dependencies:

```js
import { Simulator } from './src/sim/simulator.js';

const sim = new Simulator({ nodeCount: 5, seed: 42 });

sim.run(2_000);                    // elect a leader
console.log(sim.leader().id);      // "n4"

const index = sim.propose('set x=1');
sim.run(1_000);

console.log(sim.committed.get(index)); // { command: 'set x=1', term: 1 }
console.log(sim.nodes.map(n => [n.id, n.role, n.commitIndex]));
```

Fault injection is just methods:

```js
sim.crash('n3');
sim.setPartition([['n1', 'n2'], ['n3', 'n4', 'n5']]);
sim.heal();
sim.recover('n3');
```

## Project structure

```text
quorum/
├── index.html                 # the lab
├── assets/
│   ├── styles.css             # design system
│   ├── logo.svg · favicon.svg
│   └── og.png                 # social card
├── src/
│   ├── core/
│   │   ├── raft.js            # pure Raft state machine
│   │   └── prng.js            # seeded PRNG + seed derivation
│   ├── sim/
│   │   ├── simulator.js       # virtual clock, message bus, faults
│   │   └── scenarios.js       # fault scripts
│   └── ui/
│       └── app.js             # controls, canvas, inspector, log
├── test/
│   └── raft.test.js           # 12 safety, liveness and determinism tests
├── scripts/serve.mjs          # zero-dependency static server
└── docs/ARCHITECTURE.md       # deeper design notes
```

## Design decisions

- **Pure core, dumb shell.** `RaftNode` knows nothing about time, transport or pixels. This keeps the algorithm auditable and the tests fast.
- **Zero dependencies, zero build.** Static ES modules mean the demo is the source — no bundler, no lockfile, no framework upgrade treadmill.
- **Determinism over realism.** A real network has clocks, schedulers and entropy. A lab needs reproducibility. Virtual time and seeded randomness buy that.
- **Faults are first-class.** Crash, partition and loss are simulator operations, not a hacked "if" inside the algorithm.
- **The UI is a projection.** The renderer reads `role`, `commitIndex`, `log` and in-flight messages; it never invents state.

## Scope

QUORUM is a teaching and diagnostic implementation, **not a production consensus library**. It deliberately omits persistence, log compaction/snapshots, pre-vote, check-quorum, dynamic membership and pipelining. The log grows without bound and a single follower rejection backs `nextIndex` up by one. Those trade-offs are what make it readable — and they are listed here so nobody ships it to a bank.

## Roadmap

- [ ] Snapshot + `InstallSnapshot` to show log compaction
- [ ] Asymmetric partitions and clock skew
- [ ] Export / import a run as JSON
- [ ] Web Worker mode for very long simulations
- [ ] Log-matching property test over generated traces

## Contributing

Issues and PRs are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first; the short version is: keep it dependency-free, add a test, and prefer clarity to cleverness.

- [Architecture notes](docs/ARCHITECTURE.md)
- [Code of conduct](CODE_OF_CONDUCT.md)
- [Security policy](SECURITY.md)

## License

[MIT](LICENSE) © 2026 Ajay Krishna M.

---

<p align="center">
  <sub>Built to make distributed systems feel less like magic and more like code.</sub>
</p>
