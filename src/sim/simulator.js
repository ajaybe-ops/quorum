/**
 * The deterministic network that drives a cluster of {@link RaftNode}s.
 *
 * Virtual time advances in fixed steps. Messages carry a send time and a
 * delivery time, so the renderer can animate them in flight. Faults are
 * explicit: crash a node, drop a fraction of messages, or cut the network into
 * groups. Nothing uses the host clock or `Math.random`.
 */

import { RaftNode } from '../core/raft.js';
import { mulberry32, deriveSeed } from '../core/prng.js';

export class Simulator {
  /**
   * @param {{
   *   nodeCount?: number,
   *   seed?: number,
   *   latency?: [number, number],
   *   loss?: number,
   *   election?: [number, number],
   *   heartbeat?: number,
   *   stepMs?: number,
   * }} [options]
   */
  constructor(options = {}) {
    const nodeCount = options.nodeCount ?? 5;
    this.seed = options.seed ?? 1;
    this.stepMs = options.stepMs ?? 10;
    this.latency = options.latency ?? [18, 42];
    this.loss = options.loss ?? 0;
    this.election = options.election ?? [150, 300];
    this.heartbeat = options.heartbeat ?? 50;

    this.time = 0;
    this.rng = mulberry32(this.seed);

    const ids = Array.from({ length: nodeCount }, (_, index) => `n${index + 1}`);
    /** @type {RaftNode[]} */
    this.nodes = ids.map((id) => {
      const peers = ids.filter((other) => other !== id);
      return new RaftNode(id, {
        peers,
        rng: mulberry32(deriveSeed(this.seed, id)),
        electionMin: this.election[0],
        electionMax: this.election[1],
        heartbeatMs: this.heartbeat,
      });
    });
    /** @type {Map<string, RaftNode>} */
    this.byId = new Map(this.nodes.map((node) => [node.id, node]));

    /** @type {Array<{id:number, msg:any, sentAt:number, deliverAt:number}>} */
    this.queue = [];
    /** Messages sent but not yet delivered — used by the animation. */
    this.inFlight = [];
    this.seq = 0;

    /** @type {Array<{t:number, type:string, [key:string]: any}>} */
    this.events = [];
    /** @type {Map<number, {command:string, term:number}>} */
    this.committed = new Map();
    /** @type {Array<{term:number, leader:string, at:number}>} */
    this.leaderHistory = [];
    /** @type {Map<number, string>} */
    this.leadersByTerm = new Map();

    /** @type {string[][]|null} */
    this.partitions = null;
    /** @type {Map<string, number>} */
    this._groupIndex = new Map();

    this.sent = 0;
    this.dropped = 0;
  }

  // --------------------------------------------------------------- utilities

  /** @returns {RaftNode|null} */
  leader() {
    return this.nodes.find((node) => !node.crashed && node.role === 'leader') ?? null;
  }

  alive() {
    return this.nodes.filter((node) => !node.crashed);
  }

  get quorum() {
    return Math.floor(this.nodes.length / 2) + 1;
  }

  dropRate() {
    return this.sent === 0 ? 0 : this.dropped / this.sent;
  }

  /** Canonical state of the whole cluster (for determinism tests). */
  hash() {
    return this.nodes.map((node) => node.stateString()).join('|');
  }

  // ------------------------------------------------------------------ faults

  /** @param {string} id */
  crash(id) {
    const node = this.byId.get(id);
    if (!node || node.crashed) return false;
    node.crash();
    this.events.push({ t: this.time, type: 'crash', node: id });
    return true;
  }

  /** @param {string} id */
  recover(id) {
    const node = this.byId.get(id);
    if (!node || !node.crashed) return false;
    node.recover();
    this.events.push({ t: this.time, type: 'recover', node: id });
    return true;
  }

  /**
   * Cut the network into groups. Nodes in different groups cannot exchange
   * messages; messages already in flight are dropped when they arrive.
   * @param {string[][]} groups
   */
  setPartition(groups) {
    this.partitions = groups.map((group) => [...group]);
    this._groupIndex = new Map();
    this.partitions.forEach((group, index) => {
      for (const id of group) this._groupIndex.set(id, index);
    });
    this.events.push({
      t: this.time,
      type: 'partition',
      groups: this.partitions.map((group) => [...group]),
    });
  }

  heal() {
    if (!this.partitions) return;
    this.partitions = null;
    this._groupIndex = new Map();
    this.events.push({ t: this.time, type: 'heal' });
  }

  isBlocked(from, to) {
    if (!this.partitions) return false;
    const a = this._groupIndex.get(from);
    const b = this._groupIndex.get(to);
    if (a === undefined || b === undefined) return true;
    return a !== b;
  }

  // ------------------------------------------------------------- message bus

  schedule(msg) {
    this.sent += 1;

    if (this.loss > 0 && this.rng() < this.loss) {
      this.dropped += 1;
      return;
    }

    const [low, high] = this.latency;
    const delay = low + this.rng() * Math.max(0, high - low);
    const item = {
      id: this.seq,
      msg,
      sentAt: this.time,
      deliverAt: this.time + delay,
    };
    this.seq += 1;
    this.queue.push(item);
    this.inFlight.push(item);
  }

  drain(node) {
    const { messages, events } = node.drain();

    for (const event of events) {
      this.events.push({ t: this.time, ...event });

      if (event.type === 'leader' && !this.leadersByTerm.has(event.term)) {
        this.leadersByTerm.set(event.term, event.node);
        this.leaderHistory.push({
          term: event.term,
          leader: event.node,
          at: this.time,
        });
      }

      if (event.type === 'commit' && !this.committed.has(event.index)) {
        this.committed.set(event.index, {
          command: event.command,
          term: event.term,
        });
        this.events.push({
          t: this.time,
          type: 'cluster-commit',
          index: event.index,
          term: event.term,
          command: event.command,
          node: event.node,
        });
      }
    }

    for (const message of messages) this.schedule(message);
  }

  /**
   * Advance virtual time by `dt` milliseconds.
   * @param {number} [dt]
   */
  step(dt = this.stepMs) {
    this.time += dt;

    if (this.queue.length > 1) {
      this.queue.sort((a, b) => a.deliverAt - b.deliverAt || a.id - b.id);
    }

    const due = [];
    while (this.queue.length > 0 && this.queue[0].deliverAt <= this.time + 1e-9) {
      due.push(this.queue.shift());
    }

    for (const item of due) {
      const index = this.inFlight.indexOf(item);
      if (index !== -1) this.inFlight.splice(index, 1);

      if (this.isBlocked(item.msg.from, item.msg.to)) {
        this.dropped += 1;
        continue;
      }

      const target = this.byId.get(item.msg.to);
      if (!target || target.crashed) continue;

      target.receive(item.msg);
      this.drain(target);
    }

    for (const node of this.nodes) {
      if (node.crashed) continue;
      node.tick(dt);
      this.drain(node);
    }
  }

  /** Run for a span of virtual time. */
  run(ms) {
    const steps = Math.max(1, Math.round(ms / this.stepMs));
    for (let i = 0; i < steps; i += 1) this.step();
  }

  /**
   * Append a client command to the current leader.
   * @param {string} command
   * @returns {number|null}
   */
  propose(command) {
    const leader = this.leader();
    if (!leader) {
      this.events.push({ t: this.time, type: 'no-leader', command });
      return null;
    }
    const index = leader.propose(command);
    this.drain(leader);
    this.events.push({
      t: this.time,
      type: 'proposal',
      node: leader.id,
      index,
      command,
    });
    return index;
  }

  /** Recent history for the UI timeline. */
  termHistory(limit = 12) {
    return this.leaderHistory.slice(-limit);
  }
}
