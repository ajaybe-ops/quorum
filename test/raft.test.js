import test from 'node:test';
import assert from 'node:assert/strict';

import { RaftNode, Role, Msg } from '../src/core/raft.js';
import { Simulator } from '../src/sim/simulator.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** @param {number} [seed] @param {Record<string, unknown>} [options] */
function cluster(seed = 1, options = {}) {
  return new Simulator({ nodeCount: 5, seed, ...options });
}

// ---------------------------------------------------------------- unit: votes

test('a node denies a vote to a candidate with a stale log', () => {
  const node = new RaftNode('a', { peers: ['b', 'c'] });
  node.currentTerm = 5;
  node.log.push({ index: 1, term: 5, command: 'committed' });

  node.receive({
    from: 'b',
    type: Msg.VOTE_REQ,
    term: 5,
    lastLogIndex: 1,
    lastLogTerm: 4,
  });

  const [reply] = node.drain().messages;
  assert.equal(reply.granted, false);
});

test('a node grants one vote per term and refuses a second candidate', () => {
  const node = new RaftNode('a', { peers: ['b', 'c'] });
  const request = (from) => ({
    from,
    type: Msg.VOTE_REQ,
    term: 1,
    lastLogIndex: 0,
    lastLogTerm: 0,
  });

  node.receive(request('b'));
  const first = node.drain().messages[0];
  assert.equal(first.granted, true);
  assert.equal(node.votedFor, 'b');

  node.receive(request('c'));
  const second = node.drain().messages[0];
  assert.equal(second.granted, false);
});

// ------------------------------------------------------------- cluster: happy path

test('a healthy five-node cluster elects exactly one leader', () => {
  const sim = cluster(11);
  sim.run(2000);

  const leaders = sim.nodes.filter((node) => node.role === 'leader');
  assert.equal(leaders.length, 1);
  assert.ok(leaders[0].currentTerm >= 1);
  assert.equal(sim.leader().id, sim.leaderHistory[0].leader);
});

test('a single-node cluster elects itself and commits immediately', () => {
  const sim = new Simulator({ nodeCount: 1, seed: 3 });
  sim.run(1000);

  assert.equal(sim.nodes[0].role, 'leader');
  const index = sim.propose('set x=1');
  assert.equal(index, 1);
  sim.run(100);

  assert.equal(sim.nodes[0].commitIndex, 1);
  assert.equal(sim.nodes[0].log[1].command, 'set x=1');
  assert.deepEqual(sim.committed.get(1), { command: 'set x=1', term: 1 });
});

test('a command replicates to every node before it is committed', () => {
  const sim = cluster(2);
  sim.run(2000);

  const index = sim.propose('set a=1');
  assert.ok(index >= 1);
  sim.run(2000);

  for (const node of sim.nodes) {
    assert.equal(node.log[index]?.command, 'set a=1');
    assert.ok(node.commitIndex >= index, `${node.id} did not commit #${index}`);
  }
  assert.equal(sim.committed.get(index).command, 'set a=1');
});

// ---------------------------------------------------------- cluster: safety

test('no term ever elects two different leaders', () => {
  const sim = new Simulator({ nodeCount: 5, seed: 99, loss: 0.05 });
  const ids = sim.nodes.map((node) => node.id);

  for (let round = 0; round < 24; round += 1) {
    sim.run(250);

    if (round % 5 === 2) {
      const alive = sim.nodes.filter((node) => !node.crashed);
      if (alive.length > 2) sim.crash(alive[round % alive.length].id);
    }
    if (round % 5 === 4) {
      const down = sim.nodes.find((node) => node.crashed);
      if (down) sim.recover(down.id);
    }
    if (round === 9) sim.setPartition([[ids[0], ids[1]], [ids[2], ids[3], ids[4]]]);
    if (round === 14) sim.heal();
  }

  const byTerm = new Map();
  for (const event of sim.events.filter((item) => item.type === 'leader')) {
    if (byTerm.has(event.term)) {
      assert.equal(
        byTerm.get(event.term),
        event.node,
        `term ${event.term} elected both ${byTerm.get(event.term)} and ${event.node}`,
      );
    }
    byTerm.set(event.term, event.node);
  }

  sim.run(5000);
  assert.ok(sim.leader(), 'cluster did not recover a leader');
});

test('committed entries survive a leader crash and a new election', () => {
  const sim = cluster(7);
  sim.run(2000);

  for (let i = 1; i <= 5; i += 1) {
    sim.propose(`k${i}=v${i}`);
    sim.run(400);
  }
  sim.run(1000);

  const committed = new Map(sim.committed);
  assert.ok(committed.size >= 5);

  const oldLeader = sim.leader();
  assert.ok(oldLeader);
  sim.crash(oldLeader.id);
  sim.run(3000);
  assert.ok(sim.leader(), 'no leader after crash');

  for (let i = 1; i <= 3; i += 1) {
    sim.propose(`post${i}=1`);
    sim.run(400);
  }
  sim.run(3000);

  for (const [index, entry] of committed) {
    for (const node of sim.nodes) {
      assert.equal(
        node.log[index]?.command,
        entry.command,
        `${node.id} lost or changed #${index}`,
      );
      assert.ok(
        node.commitIndex >= index,
        `${node.id} no longer considers #${index} committed`,
      );
    }
  }
});

test('a leader cut off with a minority cannot commit, and steps down on heal', () => {
  const sim = cluster(5);
  sim.run(2000);

  const oldLeader = sim.leader();
  assert.ok(oldLeader);
  const others = sim.nodes
    .map((node) => node.id)
    .filter((id) => id !== oldLeader.id);
  const minority = [oldLeader.id, others[0]];
  const majority = others.slice(1);

  sim.setPartition([minority, majority]);

  const lostIndex = oldLeader.propose('lost=x');
  assert.ok(lostIndex >= 1);
  sim.run(3000);

  assert.ok(
    oldLeader.commitIndex < lostIndex,
    'minority leader committed without a quorum',
  );
  assert.notEqual(sim.committed.get(lostIndex)?.command, 'lost=x');

  const newLeader = majority
    .map((id) => sim.byId.get(id))
    .find((node) => node.role === 'leader');
  assert.ok(newLeader, 'majority failed to elect a leader');
  assert.ok(newLeader.currentTerm > oldLeader.currentTerm);

  const wonIndex = newLeader.propose('won=y');
  sim.run(1500);
  assert.ok(newLeader.commitIndex >= wonIndex);
  for (const id of majority) {
    assert.ok(sim.byId.get(id).commitIndex >= wonIndex);
  }

  sim.heal();
  sim.run(3000);

  assert.equal(oldLeader.role, Role.FOLLOWER, 'old leader did not step down');
  assert.notEqual(
    sim.committed.get(lostIndex)?.command,
    'lost=x',
    'losing entry was committed',
  );
  for (const node of sim.nodes) {
    assert.equal(node.log[wonIndex]?.command, 'won=y');
  }
});

test('a fully partitioned cluster elects no leader and commits nothing', () => {
  const sim = cluster(8);
  sim.setPartition([['n1'], ['n2'], ['n3'], ['n4'], ['n5']]);
  sim.run(5000);

  assert.equal(sim.leader(), null);
  assert.equal(sim.committed.size, 0);
  assert.equal(sim.propose('x=1'), null);
});

test('progress continues under a lossy network', () => {
  const sim = new Simulator({ nodeCount: 5, seed: 12, loss: 0.2 });
  sim.run(10000);

  assert.ok(sim.leader(), 'no leader under packet loss');
  const index = sim.propose('eventual=1');
  assert.ok(index);
  sim.run(8000);

  assert.equal(sim.committed.get(index)?.command, 'eventual=1');
});

test('no committed index ever maps to two different commands', () => {
  const sim = new Simulator({ nodeCount: 5, seed: 31, loss: 0.08 });
  const ids = sim.nodes.map((node) => node.id);

  for (let round = 0; round < 30; round += 1) {
    sim.run(200);
    if (round % 4 === 1) sim.propose(`c${round}=${round}`);
    if (round === 6) sim.setPartition([[ids[0], ids[1], ids[2]], [ids[3], ids[4]]]);
    if (round === 12) sim.heal();
    if (round === 18) sim.crash(ids[2]);
    if (round === 24) sim.recover(ids[2]);
  }
  sim.run(6000);

  for (const [index, entry] of sim.committed) {
    for (const node of sim.nodes) {
      if (node.commitIndex >= index) {
        assert.equal(
          node.log[index]?.command,
          entry.command,
          `${node.id} has a different command at committed index ${index}`,
        );
      }
    }
  }
});

// ---------------------------------------------------------------- determinism

test('the same seed and script replay to an identical cluster state', async () => {
  const script = (seed) => {
    const sim = new Simulator({ nodeCount: 5, seed, loss: 0.06 });
    sim.run(900);
    sim.propose('a=1');
    sim.run(700);
    sim.crash('n4');
    sim.run(800);
    sim.propose('b=2');
    sim.run(900);
    return sim.hash();
  };

  assert.equal(script(21), script(21));
  await sleep(1); // keep the test runner honest about async teardown
});
