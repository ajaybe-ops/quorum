/**
 * Fault scripts for the live lab. A scenario is just configuration plus a list
 * of `{ at, run }` actions executed against virtual time. Dynamic actions look
 * up the current leader when they fire, so a scenario still works when a
 * different node wins the first election.
 */

import { Simulator } from './simulator.js';

/** @param {import('./simulator.js').Simulator} sim */
export function leaderOf(sim) {
  return sim.leader();
}

export const scenarios = {
  stable: {
    id: 'stable',
    name: 'Stable cluster',
    blurb: 'Five nodes, a healthy network, one leader.',
    icon: '●',
    buildActions: () => [],
  },
  'leader-crash': {
    id: 'leader-crash',
    name: 'Kill the leader',
    blurb: 'Crash the elected leader and watch a new one take over.',
    icon: '✕',
    buildActions(sim) {
      let victim = null;
      return [
        {
          at: 2600,
          run() {
            const leader = leaderOf(sim);
            if (!leader) return;
            victim = leader.id;
            sim.crash(victim);
          },
        },
        {
          at: 6500,
          run() {
            if (victim) sim.recover(victim);
          },
        },
      ];
    },
  },
  partition: {
    id: 'partition',
    name: 'Network split',
    blurb: 'Cut the leader off with a minority. The majority elects a new leader.',
    icon: '⇢',
    buildActions(sim) {
      return [
        {
          at: 2600,
          run() {
            const leader = leaderOf(sim);
            if (!leader) return;
            const others = sim.nodes
              .map((node) => node.id)
              .filter((id) => id !== leader.id);
            sim.setPartition([
              [leader.id, others[0]],
              others.slice(1),
            ]);
          },
        },
        {
          at: 7200,
          run() {
            sim.heal();
          },
        },
      ];
    },
  },
  flaky: {
    id: 'flaky',
    name: 'Flaky network',
    blurb: '18% of messages vanish. Elections get messy; quorum still wins.',
    icon: '≋',
    loss: 0.18,
    buildActions: () => [],
  },
  chaos: {
    id: 'chaos',
    name: 'Chaos monkey',
    blurb: 'Random crashes, recoveries and splits every couple of seconds.',
    icon: '☠',
    chaos: true,
    buildActions: () => [],
  },
};

/** @param {string} id */
export function getScenario(id) {
  return scenarios[id] ?? scenarios.stable;
}

/**
 * Build a simulator plus its scheduled fault script.
 * @param {string} id
 * @param {{ seed?: number, nodeCount?: number }} [options]
 */
export function createScenario(id, options = {}) {
  const scenario = getScenario(id);
  const sim = new Simulator({
    nodeCount: options.nodeCount ?? scenario.nodeCount ?? 5,
    seed: options.seed ?? 1,
    loss: scenario.loss ?? 0,
    latency: scenario.latency ?? [18, 42],
    election: scenario.election ?? [150, 300],
  });
  const actions = scenario.buildActions(sim).sort((a, b) => a.at - b.at);
  return { scenario, sim, actions };
}
