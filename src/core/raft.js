/**
 * A compact, dependency-free Raft implementation.
 *
 * This module is deliberately pure: a node never reads the clock, never sends
 * anything itself, and never touches the DOM. It is driven by `tick(dt)` and
 * `receive(message)`; everything it wants to do is queued in `outbox` and
 * everything it wants to report is queued in `events`. The simulator decides
 * when messages arrive and which nodes are reachable.
 *
 * The implementation follows the Raft paper (Ongaro & Ousterhout, 2014):
 *   - terms and one vote per term
 *   - randomized election timeouts
 *   - the "up-to-date" election restriction
 *   - log matching with conflict truncation
 *   - commitment only by majority replication of a current-term entry
 */

export const Role = Object.freeze({
  FOLLOWER: 'follower',
  CANDIDATE: 'candidate',
  LEADER: 'leader',
});

export const Msg = Object.freeze({
  VOTE_REQ: 'vote-req',
  VOTE_RES: 'vote-res',
  APPEND: 'append',
  APPEND_RES: 'append-res',
});

/** Milliseconds of virtual time, independent of the host clock. */
const defaultElection = [150, 300];
const defaultHeartbeat = 50;

export class RaftNode {
  /**
   * @param {string} id
   * @param {{
   *   peers?: string[],
   *   rng?: () => number,
   *   electionMin?: number,
   *   electionMax?: number,
   *   heartbeatMs?: number,
   * }} [options]
   */
  constructor(id, options = {}) {
    this.id = id;
    this.peers = options.peers ? [...options.peers] : [];
    this.rng = options.rng ?? Math.random;
    this.electionMin = options.electionMin ?? defaultElection[0];
    this.electionMax = options.electionMax ?? defaultElection[1];
    this.heartbeatMs = options.heartbeatMs ?? defaultHeartbeat;

    /** @type {'follower'|'candidate'|'leader'} */
    this.role = Role.FOLLOWER;
    this.currentTerm = 0;
    /** @type {string|null} */
    this.votedFor = null;
    /** Index 0 is a sentinel entry so log indices are 1-based. */
    this.log = [{ index: 0, term: 0, command: null }];
    this.commitIndex = 0;
    /** @type {string|null} */
    this.leaderId = null;

    /** @type {Map<string, number>} */
    this.nextIndex = new Map();
    /** @type {Map<string, number>} */
    this.matchIndex = new Map();
    /** @type {Set<string>} */
    this.votes = new Set();

    this.electionElapsed = 0;
    this.heartbeatElapsed = 0;
    this.electionTimeout = this.randomTimeout();

    /** @type {Array<Record<string, unknown>>} */
    this.outbox = [];
    /** @type {Array<Record<string, unknown>>} */
    this.events = [];
    this.crashed = false;
  }

  // ---------------------------------------------------------------- geometry

  get lastIndex() {
    return this.log.length - 1;
  }

  get lastTerm() {
    return this.log[this.log.length - 1].term;
  }

  get majority() {
    return Math.floor((this.peers.length + 1) / 2) + 1;
  }

  get nodeCount() {
    return this.peers.length + 1;
  }

  randomTimeout() {
    const span = Math.max(0, this.electionMax - this.electionMin);
    return this.electionMin + this.rng() * span;
  }

  resetElectionTimer() {
    this.electionElapsed = 0;
    this.electionTimeout = this.randomTimeout();
  }

  // --------------------------------------------------------------- plumbing

  /** Queue an outgoing message. The term is stamped at send time. */
  send(to, type, payload = {}) {
    this.outbox.push({
      from: this.id,
      to,
      type,
      term: this.currentTerm,
      ...payload,
    });
  }

  emit(type, data = {}) {
    this.events.push({ type, node: this.id, ...data });
  }

  /**
   * Hand the simulator everything this node produced since the last drain.
   * @returns {{messages: Array<Record<string, unknown>>, events: Array<Record<string, unknown>>}}
   */
  drain() {
    const messages = this.outbox;
    const events = this.events;
    this.outbox = [];
    this.events = [];
    return { messages, events };
  }

  crash() {
    this.crashed = true;
  }

  recover() {
    this.crashed = false;
    this.heartbeatElapsed = 0;
    this.electionElapsed = 0;
    this.electionTimeout = this.randomTimeout();
  }

  // ------------------------------------------------------------ time / faults

  /**
   * Advance the node's timers.
   * @param {number} dt virtual milliseconds
   */
  tick(dt) {
    if (this.crashed) return;

    if (this.role === Role.LEADER) {
      this.heartbeatElapsed += dt;
      while (this.heartbeatElapsed >= this.heartbeatMs) {
        this.heartbeatElapsed -= this.heartbeatMs;
        this.broadcastAppend();
      }
      return;
    }

    this.electionElapsed += dt;
    if (this.electionElapsed >= this.electionTimeout) {
      this.startElection();
    }
  }

  startElection() {
    this.role = Role.CANDIDATE;
    this.currentTerm += 1;
    this.votedFor = this.id;
    this.leaderId = null;
    this.votes = new Set([this.id]);
    this.resetElectionTimer();
    this.emit('election', { term: this.currentTerm });

    for (const peer of this.peers) {
      this.send(peer, Msg.VOTE_REQ, {
        lastLogIndex: this.lastIndex,
        lastLogTerm: this.lastTerm,
      });
    }

    if (this.votes.size >= this.majority) {
      this.becomeLeader();
    }
  }

  becomeLeader() {
    this.role = Role.LEADER;
    this.leaderId = this.id;
    this.heartbeatElapsed = 0;
    for (const peer of this.peers) {
      this.nextIndex.set(peer, this.lastIndex + 1);
      this.matchIndex.set(peer, 0);
    }
    this.emit('leader', { term: this.currentTerm });
    this.broadcastAppend();
  }

  stepDown(term) {
    const previous = this.role;
    this.role = Role.FOLLOWER;
    this.leaderId = null;
    if (previous !== Role.FOLLOWER) {
      this.emit('step-down', { term, from: previous });
    }
    this.resetElectionTimer();
  }

  // ------------------------------------------------------------- replication

  broadcastAppend() {
    for (const peer of this.peers) {
      this.sendAppend(peer);
    }
  }

  sendAppend(peer) {
    const next = this.nextIndex.get(peer) ?? this.lastIndex + 1;
    const prevIndex = Math.max(0, next - 1);
    const prev = this.log[prevIndex] ?? this.log[0];
    const entries = this.log.slice(next).map((entry) => ({
      index: entry.index,
      term: entry.term,
      command: entry.command,
    }));
    this.send(peer, Msg.APPEND, {
      prevLogIndex: prevIndex,
      prevLogTerm: prev.term,
      entries,
      leaderCommit: this.commitIndex,
    });
  }

  /**
   * Append a client command if this node is the leader.
   * @param {string} command
   * @returns {number|null} the log index, or null if not leader
   */
  propose(command) {
    if (this.role !== Role.LEADER) return null;
    const index = this.lastIndex + 1;
    this.log.push({ index, term: this.currentTerm, command });
    this.emit('append', { index, term: this.currentTerm, command });
    this.broadcastAppend();
    this.advanceCommit();
    return index;
  }

  advanceCommit() {
    let next = this.commitIndex;
    for (let index = this.lastIndex; index > this.commitIndex; index -= 1) {
      const entry = this.log[index];
      // Only current-term entries are committed by counting replicas.
      if (entry.term !== this.currentTerm) continue;

      let replicas = 1; // the leader itself
      for (const peer of this.peers) {
        if ((this.matchIndex.get(peer) ?? 0) >= index) replicas += 1;
      }
      if (replicas >= this.majority) {
        next = index;
        break;
      }
    }

    if (next > this.commitIndex) {
      const previous = this.commitIndex;
      this.commitIndex = next;
      for (let index = previous + 1; index <= next; index += 1) {
        const entry = this.log[index];
        this.emit('commit', {
          index,
          term: entry.term,
          command: entry.command,
        });
      }
    }
  }

  // ---------------------------------------------------------------- messages

  /**
   * Deliver an inbound message.
   * @param {Record<string, any>} msg
   */
  receive(msg) {
    if (this.crashed) return;

    if (msg.term > this.currentTerm) {
      this.currentTerm = msg.term;
      this.votedFor = null;
      if (this.role !== Role.FOLLOWER) {
        this.stepDown(msg.term);
      } else {
        this.resetElectionTimer();
      }
    }

    switch (msg.type) {
      case Msg.VOTE_REQ:
        this.onVoteRequest(msg);
        break;
      case Msg.VOTE_RES:
        this.onVoteResponse(msg);
        break;
      case Msg.APPEND:
        this.onAppend(msg);
        break;
      case Msg.APPEND_RES:
        this.onAppendResponse(msg);
        break;
      default:
        break;
    }
  }

  onVoteRequest(msg) {
    const upToDate =
      msg.lastLogTerm > this.lastTerm ||
      (msg.lastLogTerm === this.lastTerm && msg.lastLogIndex >= this.lastIndex);
    const canVote = this.votedFor === null || this.votedFor === msg.from;
    const granted =
      msg.term === this.currentTerm && canVote && upToDate;

    if (granted) {
      this.votedFor = msg.from;
      this.resetElectionTimer();
      this.emit('vote-granted', { term: this.currentTerm, candidate: msg.from });
    }

    this.send(msg.from, Msg.VOTE_RES, { granted });
  }

  onVoteResponse(msg) {
    if (
      this.role !== Role.CANDIDATE ||
      msg.term !== this.currentTerm ||
      !msg.granted
    ) {
      return;
    }
    this.votes.add(msg.from);
    if (this.votes.size >= this.majority) {
      this.becomeLeader();
    }
  }

  onAppend(msg) {
    if (msg.term < this.currentTerm) {
      this.send(msg.from, Msg.APPEND_RES, {
        success: false,
        matchIndex: this.lastIndex,
      });
      return;
    }

    if (this.role !== Role.FOLLOWER) {
      this.stepDown(msg.term);
    }
    this.leaderId = msg.from;
    this.resetElectionTimer();

    const prev = this.log[msg.prevLogIndex];
    if (!prev || prev.term !== msg.prevLogTerm) {
      this.send(msg.from, Msg.APPEND_RES, {
        success: false,
        matchIndex: this.lastIndex,
      });
      return;
    }

    let index = msg.prevLogIndex;
    for (const entry of msg.entries) {
      index += 1;
      const local = this.log[index];

      if (local && local.term === entry.term) {
        // Entries with the same index and term are identical.
        continue;
      }

      if (local) {
        // Never truncate an entry that is already committed. In a correct
        // run this never happens; rejecting is the safe response.
        if (index <= this.commitIndex) {
          this.send(msg.from, Msg.APPEND_RES, {
            success: false,
            matchIndex: this.commitIndex,
          });
          return;
        }
        this.log.length = index;
        this.emit('truncate', { from: index });
      }

      this.log.push({
        index,
        term: entry.term,
        command: entry.command,
      });
      this.emit('append', {
        index,
        term: entry.term,
        command: entry.command,
      });
    }

    if (msg.leaderCommit > this.commitIndex) {
      const target = Math.min(msg.leaderCommit, this.lastIndex);
      if (target > this.commitIndex) {
        const previous = this.commitIndex;
        this.commitIndex = target;
        for (let i = previous + 1; i <= target; i += 1) {
          const entry = this.log[i];
          this.emit('commit', {
            index: i,
            term: entry.term,
            command: entry.command,
          });
        }
      }
    }

    this.send(msg.from, Msg.APPEND_RES, {
      success: true,
      matchIndex: this.lastIndex,
    });
  }

  onAppendResponse(msg) {
    if (this.role !== Role.LEADER || msg.term !== this.currentTerm) return;

    if (msg.success) {
      const previous = this.matchIndex.get(msg.from) ?? 0;
      const matched = Math.max(previous, msg.matchIndex);
      this.matchIndex.set(msg.from, matched);
      this.nextIndex.set(msg.from, matched + 1);
      this.advanceCommit();
      return;
    }

    // Back up one entry and try again. The demo keeps this simple on purpose;
    // a production implementation uses a conflict-index hint instead.
    const next = Math.max(1, (this.nextIndex.get(msg.from) ?? this.lastIndex + 1) - 1);
    this.nextIndex.set(msg.from, next);
    this.sendAppend(msg.from);
  }

  // -------------------------------------------------------------- inspection

  snapshot() {
    return {
      id: this.id,
      role: this.role,
      term: this.currentTerm,
      votedFor: this.votedFor,
      leaderId: this.leaderId,
      commitIndex: this.commitIndex,
      lastIndex: this.lastIndex,
      crashed: this.crashed,
      log: this.log.map((entry) => ({ ...entry })),
    };
  }

  /** Canonical state string used to prove deterministic replay. */
  stateString() {
    return JSON.stringify([
      this.id,
      this.role,
      this.currentTerm,
      this.votedFor,
      this.commitIndex,
      this.leaderId,
      this.log.map((entry) => [entry.term, entry.command]),
    ]);
  }
}
