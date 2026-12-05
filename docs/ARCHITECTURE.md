# Architecture

This document explains how QUORUM is put together, why the boundaries are where they are, and what the simulator guarantees.

- [Goals and non-goals](#goals-and-non-goals)
- [Module map](#module-map)
- [The Raft state machine](#the-raft-state-machine)
- [Messages](#messages)
- [Elections](#elections)
- [Replication and commitment](#replication-and-commitment)
- [Fault model](#fault-model)
- [Determinism contract](#determinism-contract)
- [The rendering pipeline](#the-rendering-pipeline)
- [Testing strategy](#testing-strategy)
- [Extending it](#extending-it)
- [Known limits](#known-limits)
- [References](#references)

---

## Goals and non-goals

**Goals**

1. Implement Raft faithfully enough that the safety properties are meaningful.
2. Make every state transition observable and reproducible.
3. Keep the whole thing readable: plain ES modules, no build, no dependencies.
4. Treat faults as first-class operations, not as special cases inside the algorithm.

**Non-goals**

Production consensus. QUORUM does not persist anything, does not compact its log, and does not implement pre-vote, check-quorum, leadership transfer or dynamic membership. See [Known limits](#known-limits).

## Module map

```text
src/core/raft.js        Pure Raft state machine. No clock, no I/O, no DOM.
src/core/prng.js        mulberry32 + stable seed derivation.
src/sim/simulator.js    Virtual clock, message bus, partitions, crashes, loss.
src/sim/scenarios.js    Fault scripts expressed as { at, run } actions.
src/ui/app.js           Controls, canvas renderer, inspector, event log, timeline.
scripts/serve.mjs       Zero-dependency static server for local development.
test/raft.test.js       Safety, liveness and determinism tests.
```

The dependency direction is one-way:

```text
ui  ──▶  sim  ──▶  core
```

`core` imports nothing. `sim` imports `core`. `ui` imports `sim` and `core` (for the PRNG used by the chaos scenario). Nothing imports `ui`.

## The Raft state machine

`RaftNode` is a plain class. The fields below are the entire algorithm; everything else is presentation.

| Field | Meaning |
| --- | --- |
| `role` | `follower`, `candidate` or `leader` |
| `currentTerm` | Latest term this node has seen |
| `votedFor` | Candidate id voted for in `currentTerm` (or `null`) |
| `log` | 1-based entries `{ index, term, command }`; index 0 is a sentinel |
| `commitIndex` | Highest index known to be committed |
| `leaderId` | Last leader this node heard from |
| `nextIndex` | Per-peer index to send next (leader only) |
| `matchIndex` | Per-peer highest replicated index (leader only) |
| `votes` | Votes received in the current election (candidate only) |
| `electionElapsed` / `electionTimeout` | Randomized election timer |
| `heartbeatElapsed` | Leader heartbeat timer |
| `outbox` / `events` | Messages and facts produced since the last drain |
| `crashed` | Set by the simulator; a crashed node does no work |

Two methods drive it:

```js
node.tick(dt);        // timers: heartbeat or election timeout
node.receive(message); // messages: votes and log replication
```

The node never calls out. Everything it produces is drained by the simulator:

```js
const { messages, events } = node.drain();
```

This is the key design decision. Because the node has no transport and no clock, a test can advance it by arbitrary amounts and inspect every message, and the browser can animate the exact same messages.

## Messages

Four message types, all carrying the sender's `currentTerm`:

| Type | Direction | Payload |
| --- | --- | --- |
| `vote-req` | candidate → peer | `lastLogIndex`, `lastLogTerm` |
| `vote-res` | peer → candidate | `granted` |
| `append` | leader → peer | `prevLogIndex`, `prevLogTerm`, `entries[]`, `leaderCommit` |
| `append-res` | peer → leader | `success`, `matchIndex` |

`AppendEntries` doubles as the heartbeat: it is sent every 50 ms even when `entries` is empty.

**Vote rule.** A node grants a vote only if the candidate's term matches, it has not voted for anyone else this term, and the candidate's log is at least as up-to-date:

```text
candidate.lastLogTerm > local.lastLogTerm
  || (candidate.lastLogTerm === local.lastLogTerm
      && candidate.lastLogIndex >= local.lastIndex)
```

**Log matching.** On `append`, a follower verifies `prevLogIndex`/`prevLogTerm`. If it matches, it walks the entries, skips identical `(index, term)` pairs, truncates on the first conflict, and appends. A follower never truncates a committed index; if asked to, it rejects — that would indicate a safety bug.

## Elections

```mermaid
sequenceDiagram
    autonumber
    participant n1
    participant n2
    participant n3
    participant n4
    participant n5

    Note over n1: election timeout (150–300 ms)
    n1->>n2: vote-req (term 2, lastLog)
    n1->>n3: vote-req (term 2, lastLog)
    n1->>n4: vote-req (term 2, lastLog)
    n1->>n5: vote-req (term 2, lastLog)
    n2-->>n1: vote-res granted
    n3-->>n1: vote-res granted
    Note over n1: 3 of 5 → leader for term 2
    n1->>n2: append (heartbeat, term 2)
    n1->>n3: append (heartbeat, term 2)
    n1->>n4: append (heartbeat, term 2)
    n1->>n5: append (heartbeat, term 2)
```

- Every node starts as a follower with a randomized timeout in `[150, 300]` ms.
- The first node to time out increments `currentTerm`, votes for itself, and requests votes.
- A majority (`floor(n/2) + 1`) makes it leader. A split vote resolves because timeouts are randomized again.
- Any message with a higher term forces a step-down and clears `votedFor`.

## Replication and commitment

```mermaid
sequenceDiagram
    autonumber
    participant C as client
    participant L as leader n1
    participant F1 as n2
    participant F2 as n3

    C->>L: propose("set x=1")
    Note over L: append #7 (term 3)
    L->>F1: append (prev=6, entries=[#7])
    L->>F2: append (prev=6, entries=[#7])
    F1-->>L: append-res success, matchIndex=7
    F2-->>L: append-res success, matchIndex=7
    Note over L: 3 of 5 replicas → commitIndex=7
    L->>F1: append (leaderCommit=7)
    L->>F2: append (leaderCommit=7)
```

Two rules matter:

1. **Only current-term entries are committed by counting replicas.** An entry from an older term becomes committed when a later current-term entry commits. This is the Raft paper's Figure 8 rule and is implemented in `advanceCommit()`.
2. **A follower's commit index is `min(leaderCommit, lastNewEntryIndex)`** — it never commits beyond the entries the leader has actually sent it.

A leader in a minority can still accept `propose()` and append locally, but replication to a majority never happens, so `commitIndex` does not move. That is exactly what the **Network split** scenario demonstrates.

## Fault model

| Operation | Effect |
| --- | --- |
| `crash(id)` | Node stops ticking and drops inbound messages. In-flight messages it already sent still arrive. |
| `recover(id)` | Node resumes with its log intact and a fresh election timer. |
| `setPartition(groups)` | Messages between different groups are dropped on arrival. In-flight messages are affected too. |
| `heal()` | Links are restored. Nodes converge through normal Raft. |
| `loss` (constructor) | Fraction of messages dropped at send time. |

`drop` events are counted in `sim.dropped` and surfaced as the HUD's **dropped** percentage.

## Determinism contract

QUORUM guarantees that the same seed and the same scripted actions produce the same cluster state. It achieves this with four rules:

1. **No hidden entropy.** All randomness comes from `mulberry32` streams derived from the seed. Each node gets its own stream (`deriveSeed(seed, id)`), so one node's timer draws do not shift another's.
2. **Virtual time only.** Time advances by a fixed 10 ms tick. No `Date.now()` or `setTimeout` participates in the simulation.
3. **Stable ordering.** The delivery queue is sorted by `(deliverAt, id)`. Events are appended in processing order.
4. **No ambient state.** The core reads no globals and iteration follows array/Map insertion order.

The test `the same seed and script replay to an identical cluster state` runs a scripted 3.3 s scenario twice and compares `sim.hash()`.

## The rendering pipeline

The UI runs a `requestAnimationFrame` loop:

```text
real Δt × speed  ──▶  accumulate  ──▶  N × sim.step(10 ms)
                                      │
                                      ├── deliver due messages
                                      ├── tick every live node
                                      └── execute scenario actions
                                      │
                                      ▼
                              draw(sim, virtual time)
```

- **Packets** are interpolated between `sentAt` and `deliverAt` using the simulator's virtual clock, so pausing freezes them mid-flight.
- **Nodes** are drawn from `role`, `currentTerm`, `lastIndex` and `commitIndex`.
- **Partitioned links** are dashed and tinted rose; the inspector and event log show why.
- **The canvas never mutates state.** Clicking selects a node; the inspector's buttons call `sim.crash()` / `sim.recover()`.

The HUD and panels update at ~10 Hz rather than 60 Hz to keep DOM work off the animation path.

## Testing strategy

`node --test` runs the suite with no dependencies. Tests fall into three groups:

**Protocol unit tests**

- A stale-log candidate is denied a vote.
- A node grants exactly one vote per term.

**Cluster safety / liveness**

- Exactly one leader in a healthy cluster; a single node elects itself and commits.
- A command reaches every node before it is reported committed.
- No term ever elects two different leaders, even with crashes and a partition.
- Committed entries survive a leader crash and a new election.
- A minority leader cannot commit, and the majority elects a higher term.
- A fully partitioned cluster makes no progress.
- A lossy network still makes progress.
- No committed index ever maps to two commands.

**Determinism**

- Two runs with the same seed hash identically.

To add a test, import `Simulator` and drive it directly:

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { Simulator } from '../src/sim/simulator.js';

test('my invariant', () => {
  const sim = new Simulator({ nodeCount: 5, seed: 123 });
  sim.run(2_000);
  sim.crash(sim.leader().id);
  sim.run(3_000);
  assert.ok(sim.leader());
});
```

## Extending it

**Add a scenario.** Add an entry to `src/sim/scenarios.js`:

```js
slowLink: {
  id: 'slowLink',
  name: 'Slow link',
  blurb: 'High latency between two nodes.',
  icon: '⏳',
  latency: [180, 240],
  buildActions: () => [],
},
```

The UI builds its buttons from `Object.values(scenarios)`, so the scenario appears automatically.

**Change timing.** Pass `election` or `heartbeat` to the `Simulator` constructor. The defaults are 150–300 ms and 50 ms.

**Add a message type.** Extend `Msg`, add a `receive` case in `src/core/raft.js`, and schedule replies through `send()`. The simulator does not need to change.

**Add a node field.** Add it to the class and to `stateString()` so determinism tests cover it. If the UI should show it, add it to `snapshot()`.

## Known limits

- **No persistence.** A crashed node keeps its log in memory. A process restart would not.
- **No snapshots.** The log grows for as long as the demo runs.
- **One-step backtracking.** A rejected `AppendEntries` decrements `nextIndex` by one instead of using a conflict-index hint. Correct, but slower to repair long divergences.
- **No pre-vote / check-quorum.** A partitioned node can disrupt a healthy cluster when it rejoins, which is a known Raft liveness issue solved by pre-vote in production systems.
- **No membership changes.** The node set is fixed at construction.
- **The UI is not a benchmark.** Rendering time is independent of protocol correctness; the tests exercise the core directly.

## References

- Diego Ongaro and John Ousterhout, _In Search of an Understandable Consensus Algorithm (Raft)_, USENIX ATC 2014.
- Ongaro's PhD thesis, _Consensus: Bridging Theory and Practice_ (2014).
- `etcd/raft` for a production-grade implementation of the same state machine.
- MIT 6.824 lectures on Raft, for the fault-injection and testing mindset.
