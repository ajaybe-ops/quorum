import { Simulator } from '../sim/simulator.js';
import { scenarios, leaderOf } from '../sim/scenarios.js';
import { mulberry32 } from '../core/prng.js';

const NODE_COLORS = {
  n1: '#22d3ee',
  n2: '#a78bfa',
  n3: '#fbbf24',
  n4: '#34d399',
  n5: '#fb7185',
  n6: '#60a5fa',
  n7: '#f472b6',
};

const ROLE_COLORS = {
  leader: '#fbbf24',
  candidate: '#a78bfa',
  follower: '#22d3ee',
};

const MESSAGE_COLORS = {
  'vote-req': '#22d3ee',
  'vote-res': '#38bdf8',
  append: '#fbbf24',
  'append-res': '#34d399',
};

const EVENT_CLASS = {
  election: 'ev-violet',
  'step-down': 'ev-violet',
  leader: 'ev-amber',
  proposal: 'ev-cyan',
  'cluster-commit': 'ev-green',
  crash: 'ev-rose',
  partition: 'ev-rose',
  truncate: 'ev-rose',
  recover: 'ev-green',
  heal: 'ev-green',
  'no-leader': 'ev-muted',
};

const $ = (selector, root = document) => root.querySelector(selector);

const canvas = $('#cluster');
const ctx = canvas.getContext('2d');

const state = {
  sim: null,
  scenarioId: 'stable',
  seed: 0,
  playing: true,
  speed: 1,
  selected: null,
  autoTraffic: false,
  actions: [],
  remainder: 0,
  lastEventIndex: 0,
  lastTimelineSig: null,
  lastInspectorSig: null,
  lastPanelAt: 0,
  nextAuto: 0,
  chaosAt: 0,
  chaosRng: Math.random,
  cmdSeq: 0,
  width: 0,
  height: 0,
  dpr: 1,
  nodeRadius: 30,
  positions: new Map(),
};

// ----------------------------------------------------------------- utilities

function newSeed() {
  return (Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => {
    switch (character) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });
}

function hexToRgba(hex, alpha) {
  const value = hex.replace('#', '');
  const red = parseInt(value.slice(0, 2), 16);
  const green = parseInt(value.slice(2, 4), 16);
  const blue = parseInt(value.slice(4, 6), 16);
  return `rgba(${red}, ${green}, ${blue}, ${alpha})`;
}

function formatEvent(event) {
  switch (event.type) {
    case 'election':
      return `${event.node} starts an election for term ${event.term}`;
    case 'leader':
      return `${event.node} wins term ${event.term}`;
    case 'step-down':
      return `${event.node} steps down at term ${event.term}`;
    case 'proposal':
      return `${event.node} appends #${event.index} · ${event.command}`;
    case 'cluster-commit':
      return `#${event.index} · ${event.command} committed`;
    case 'crash':
      return `${event.node} crashed`;
    case 'recover':
      return `${event.node} rejoined the cluster`;
    case 'partition':
      return `network split → ${event.groups
        .map((group) => `{${group.join(' ')}}`)
        .join(' | ')}`;
    case 'heal':
      return 'network healed';
    case 'truncate':
      return `${event.node} truncated its log from #${event.from}`;
    case 'no-leader':
      return 'command dropped — no leader to accept it';
    default:
      return null;
  }
}

// ------------------------------------------------------------ layout / canvas

function resize() {
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return;

  state.width = rect.width;
  state.height = rect.height;
  state.dpr = Math.min(window.devicePixelRatio || 1, 2);

  canvas.width = Math.round(rect.width * state.dpr);
  canvas.height = Math.round(rect.height * state.dpr);
  ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
  layout();
}

function layout() {
  if (!state.sim) return;
  const nodes = state.sim.nodes;
  const centerX = state.width / 2;
  const centerY = state.height / 2 - 6;
  const ring = Math.max(80, Math.min(state.width, state.height) * 0.31);
  const radius = Math.max(22, Math.min(34, Math.min(state.width, state.height) * 0.048));

  state.nodeRadius = radius;
  state.positions.clear();

  nodes.forEach((node, index) => {
    const angle = -Math.PI / 2 + (index / Math.max(1, nodes.length)) * Math.PI * 2;
    state.positions.set(node.id, {
      x: centerX + Math.cos(angle) * (nodes.length === 1 ? 0 : ring),
      y: centerY + Math.sin(angle) * (nodes.length === 1 ? 0 : ring),
    });
  });
}

function position(id) {
  return state.positions.get(id);
}

function draw(now) {
  const { width, height } = state;
  if (!width || !height) return;

  ctx.clearRect(0, 0, width, height);
  if (!state.sim) return;

  const sim = state.sim;

  // Network edges.
  for (let i = 0; i < sim.nodes.length; i += 1) {
    for (let j = i + 1; j < sim.nodes.length; j += 1) {
      const a = position(sim.nodes[i].id);
      const b = position(sim.nodes[j].id);
      if (!a || !b) continue;

      const blocked = sim.isBlocked(sim.nodes[i].id, sim.nodes[j].id);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.lineWidth = 1;
      if (blocked) {
        ctx.setLineDash([4, 7]);
        ctx.strokeStyle = 'rgba(251, 113, 133, 0.24)';
      } else {
        ctx.setLineDash([]);
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.105)';
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  // In-flight messages.
  for (const item of sim.inFlight) {
    if (sim.time < item.sentAt || sim.time > item.deliverAt) continue;
    const from = position(item.msg.from);
    const to = position(item.msg.to);
    if (!from || !to) continue;

    const span = Math.max(0.001, item.deliverAt - item.sentAt);
    const t = Math.min(1, Math.max(0, (sim.time - item.sentAt) / span));
    const deltaX = to.x - from.x;
    const deltaY = to.y - from.y;
    const length = Math.hypot(deltaX, deltaY) || 1;
    const bend = 12;
    const controlX = (from.x + to.x) / 2 - (deltaY / length) * bend;
    const controlY = (from.y + to.y) / 2 + (deltaX / length) * bend;

    const x =
      (1 - t) * (1 - t) * from.x + 2 * (1 - t) * t * controlX + t * t * to.x;
    const y =
      (1 - t) * (1 - t) * from.y + 2 * (1 - t) * t * controlY + t * t * to.y;

    const color = MESSAGE_COLORS[item.msg.type] ?? '#94a3b8';
    ctx.save();
    ctx.shadowColor = color;
    ctx.shadowBlur = 12;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, item.msg.type.startsWith('append') ? 3.1 : 2.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  for (const node of sim.nodes) drawNode(node, now);
}

function drawNode(node, now) {
  const point = position(node.id);
  if (!point) return;

  const radius = state.nodeRadius;
  const nodeColor = NODE_COLORS[node.id] ?? '#94a3b8';
  const roleColor = node.crashed ? '#64748b' : ROLE_COLORS[node.role] ?? '#94a3b8';
  const selected = state.selected === node.id;

  if (!node.crashed) {
    const glowRadius = radius * (node.role === 'leader' ? 2.5 : 1.9);
    const alpha =
      node.role === 'leader' ? 0.2 + 0.07 * Math.sin(now / 320) : 0.11;
    const glow = ctx.createRadialGradient(
      point.x,
      point.y,
      radius * 0.35,
      point.x,
      point.y,
      glowRadius,
    );
    glow.addColorStop(0, hexToRgba(roleColor, Math.max(0.05, alpha)));
    glow.addColorStop(1, hexToRgba(roleColor, 0));
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(point.x, point.y, glowRadius, 0, Math.PI * 2);
    ctx.fill();
  }

  if (selected) {
    ctx.setLineDash([3, 4]);
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = 'rgba(232, 238, 251, 0.62)';
    ctx.beginPath();
    ctx.arc(point.x, point.y, radius + 8, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  ctx.beginPath();
  ctx.arc(point.x, point.y, radius, 0, Math.PI * 2);
  ctx.fillStyle = node.crashed ? 'rgba(24, 34, 51, 0.72)' : '#0a1220';
  ctx.fill();
  ctx.lineWidth = node.role === 'leader' ? 2.4 : 1.7;
  ctx.strokeStyle = roleColor;
  ctx.stroke();

  if (node.crashed) {
    const arm = radius * 0.34;
    ctx.strokeStyle = '#fb7185';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(point.x - arm, point.y - arm);
    ctx.lineTo(point.x + arm, point.y + arm);
    ctx.moveTo(point.x + arm, point.y - arm);
    ctx.lineTo(point.x - arm, point.y + arm);
    ctx.stroke();
  } else {
    ctx.fillStyle = nodeColor;
    ctx.beginPath();
    ctx.arc(point.x, point.y, Math.max(2.4, radius * 0.16), 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `650 ${Math.round(radius * 0.58)}px "Segoe UI", system-ui, sans-serif`;
  ctx.fillStyle = node.crashed ? '#8494ac' : '#e8eefb';
  ctx.fillText(node.id, point.x, point.y - 1);

  ctx.font = '600 10.5px ui-monospace, Consolas, monospace';
  ctx.fillStyle = roleColor;
  ctx.fillText(node.crashed ? 'offline' : node.role, point.x, point.y + radius + 15);

  ctx.font = '500 9.5px ui-monospace, Consolas, monospace';
  ctx.fillStyle = 'rgba(142, 160, 186, 0.85)';
  ctx.fillText(
    `T${node.currentTerm} · log ${node.lastIndex}`,
    point.x,
    point.y + radius + 29,
  );
}

// ------------------------------------------------------------------- events

function appendEvents() {
  const sim = state.sim;
  const log = $('#log');
  let added = false;

  for (; state.lastEventIndex < sim.events.length; state.lastEventIndex += 1) {
    const event = sim.events[state.lastEventIndex];
    const text = formatEvent(event);
    if (!text) continue;

    const row = document.createElement('div');
    row.className = `log-row ${EVENT_CLASS[event.type] ?? 'ev-muted'}`;
    row.innerHTML =
      `<span class="t">${(event.t / 1000).toFixed(2)}s</span>` +
      `<span class="m">${escapeHtml(text)}</span>`;
    log.appendChild(row);
    added = true;
  }

  if (!added) return;
  while (log.childElementCount > 90) log.firstElementChild.remove();
  log.scrollTop = log.scrollHeight;
}

function updateTimeline() {
  const history = state.sim.termHistory(14);
  const signature = history.map((item) => `${item.term}:${item.leader}`).join(',');
  if (signature === state.lastTimelineSig) return;
  state.lastTimelineSig = signature;

  const timeline = $('#timeline');
  if (history.length === 0) {
    timeline.innerHTML = '<span class="empty">Waiting for the first election…</span>';
    return;
  }

  timeline.innerHTML = history
    .map(
      (item) =>
        `<span class="term-chip" style="--c:${NODE_COLORS[item.leader] ?? '#94a3b8'}">` +
        `<b>T${item.term}</b><i>${item.leader}</i></span>`,
    )
    .join('');
}

function inspectorSignature(node) {
  if (!node) return 'none';
  const last = node.log[node.log.length - 1];
  return [
    node.id,
    node.role,
    node.currentTerm,
    node.commitIndex,
    node.lastIndex,
    node.crashed,
    node.votedFor,
    last?.term,
    last?.command,
  ].join('|');
}

function updateInspector(force = false) {
  const node = state.selected ? state.sim.byId.get(state.selected) : null;
  const signature = inspectorSignature(node);
  if (!force && signature === state.lastInspectorSig) return;
  state.lastInspectorSig = signature;

  const container = $('#inspector');
  if (!node) {
    container.innerHTML =
      '<p class="empty">Click any node to inspect its term, vote, log and commit index.</p>';
    return;
  }

  const entries = node.log.slice(-6);
  const rows = entries
    .map(
      (entry) =>
        `<div class="entry ${entry.index <= node.commitIndex ? 'committed' : ''}">` +
        `<span>#${entry.index}</span><span>T${entry.term}</span>` +
        `<span>${escapeHtml(entry.command ?? '—')}</span></div>`,
    )
    .join('');

  container.innerHTML = `
    <div class="insp-head">
      <span class="node-dot" style="--c:${NODE_COLORS[node.id] ?? '#94a3b8'}"></span>
      <b>${node.id}</b>
      <span class="badge ${node.role}">${node.crashed ? 'offline' : node.role}</span>
    </div>
    <div class="metrics">
      <div><small>term</small><b>${node.currentTerm}</b></div>
      <div><small>voted</small><b>${node.votedFor ?? '—'}</b></div>
      <div><small>commit</small><b>${node.commitIndex}</b></div>
      <div><small>log</small><b>${node.lastIndex}</b></div>
    </div>
    <div class="log-entries">
      ${rows || '<div class="empty">empty log</div>'}
    </div>
    <button class="btn sm ${node.crashed ? 'ghost' : 'danger'}" type="button" data-action="toggle-crash">
      ${node.crashed ? 'Bring back online' : 'Crash this node'}
    </button>
  `;

  container
    .querySelector('[data-action="toggle-crash"]')
    .addEventListener('click', () => {
      if (node.crashed) state.sim.recover(node.id);
      else state.sim.crash(node.id);
      state.lastInspectorSig = null;
      updateInspector(true);
      updatePanels(performance.now());
    });
}

function updatePanels(now) {
  const sim = state.sim;
  const leader = leaderOf(sim);
  const maxTerm = sim.nodes.reduce((max, node) => Math.max(max, node.currentTerm), 0);

  $('#hudTerm').textContent = String(maxTerm);
  $('#hudLeader').textContent = leader ? leader.id : '—';
  $('#hudCommitted').textContent = String(sim.committed.size);
  $('#hudAlive').textContent = `${sim.alive().length}/${sim.nodes.length}`;
  $('#hudDropped').textContent = `${Math.round(sim.dropRate() * 100)}%`;
  $('#btnAppend').disabled = !leader;

  appendEvents();
  updateTimeline();
  updateInspector();
  state.lastPanelAt = now;
}

// ------------------------------------------------------------------- actions

function appendEntry() {
  state.cmdSeq += 1;
  const key = String.fromCharCode(97 + ((state.cmdSeq - 1) % 6));
  state.sim.propose(`set ${key}=${state.cmdSeq}`);
  updatePanels(performance.now());
}

function advance(ms) {
  if (!state.sim) return;
  state.remainder += ms;
  let guard = 0;

  while (state.remainder >= state.sim.stepMs && guard < 2400) {
    state.sim.step(state.sim.stepMs);
    state.remainder -= state.sim.stepMs;
    guard += 1;
    runDueActions();

    if (state.autoTraffic && state.sim.time >= state.nextAuto) {
      state.nextAuto = state.sim.time + 900;
      appendEntry();
    }

    if (state.scenarioId === 'chaos') chaosTick();
  }

  if (guard >= 2400) state.remainder = 0;
}

function runDueActions() {
  while (state.actions.length > 0 && state.actions[0].at <= state.sim.time) {
    const action = state.actions.shift();
    try {
      action.run();
    } catch (error) {
      console.error('scenario action failed', error);
    }
  }
}

function chaosTick() {
  const sim = state.sim;
  if (sim.time < state.chaosAt) return;
  state.chaosAt = sim.time + 1800;

  const alive = sim.nodes.filter((node) => !node.crashed);
  const down = sim.nodes.filter((node) => node.crashed);
  const roll = state.chaosRng();

  if (roll < 0.42 && alive.length > 2) {
    sim.crash(alive[Math.floor(state.chaosRng() * alive.length)].id);
  } else if (roll < 0.78 && down.length > 0) {
    sim.recover(down[Math.floor(state.chaosRng() * down.length)].id);
  } else if (!sim.partitions && alive.length >= 4) {
    const ids = alive.map((node) => node.id);
    const cut = 2 + Math.floor(state.chaosRng() * (ids.length - 3));
    sim.setPartition([ids.slice(0, cut), ids.slice(cut)]);
  } else if (sim.partitions) {
    sim.heal();
  }
}

function updateTransport() {
  const play = $('#btnPlay');
  play.textContent = state.playing ? '❚❚' : '▶';
  play.setAttribute('aria-label', state.playing ? 'Pause' : 'Play');

  const auto = $('#btnAuto');
  auto.textContent = `Auto traffic: ${state.autoTraffic ? 'on' : 'off'}`;
  auto.classList.toggle('on', state.autoTraffic);

  const leader = leaderOf(state.sim);
  $('#btnAppend').disabled = !leader;
}

function reset(scenarioId = state.scenarioId, seedOverride = null) {
  const scenario = scenarios[scenarioId] ?? scenarios.stable;
  const seed = seedOverride ?? newSeed();

  const sim = new Simulator({
    nodeCount: scenario.nodeCount ?? 5,
    seed,
    loss: scenario.loss ?? 0,
    latency: scenario.latency ?? [18, 42],
    election: scenario.election ?? [150, 300],
  });

  state.sim = sim;
  state.scenarioId = scenario.id;
  state.seed = seed;
  state.actions = scenario.buildActions(sim).sort((a, b) => a.at - b.at);
  state.playing = true;
  state.selected = null;
  state.autoTraffic = false;
  state.remainder = 0;
  state.lastEventIndex = 0;
  state.lastTimelineSig = null;
  state.lastInspectorSig = null;
  state.nextAuto = 900;
  state.chaosAt = 3000;
  state.chaosRng = mulberry32(seed ^ 0x51ed270b);
  state.cmdSeq = 0;

  $('#log').innerHTML = '';
  $('#timeline').innerHTML = '';
  $('#scenarioNote').textContent = scenario.blurb;
  $('#seed').textContent = String(seed);
  $('#inspectorHint').textContent = 'click a node';

  for (const button of document.querySelectorAll('[data-scenario]')) {
    button.classList.toggle('active', button.dataset.scenario === scenario.id);
  }
  for (const button of document.querySelectorAll('[data-speed]')) {
    button.classList.toggle('active', Number(button.dataset.speed) === state.speed);
  }

  const url = new URL(window.location.href);
  url.searchParams.set('seed', String(seed));
  url.searchParams.set('scenario', scenario.id);
  window.history.replaceState(null, '', url);

  layout();
  updateTransport();
  updatePanels(performance.now());
}

function togglePlay() {
  state.playing = !state.playing;
  updateTransport();
}

function step() {
  state.playing = false;
  advance(120);
  updateTransport();
  updatePanels(performance.now());
  draw(performance.now());
}

function toggleAuto() {
  state.autoTraffic = !state.autoTraffic;
  state.nextAuto = state.sim.time + 300;
  updateTransport();
}

// --------------------------------------------------------------------- init

function buildScenarios() {
  const grid = $('#scenarios');
  grid.innerHTML = '';

  for (const scenario of Object.values(scenarios)) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'scenario';
    button.dataset.scenario = scenario.id;
    button.title = scenario.blurb;
    button.innerHTML =
      `<span class="sc-icon" aria-hidden="true">${scenario.icon}</span>` +
      `<span class="sc-name">${scenario.name}</span>`;
    button.addEventListener('click', () => reset(scenario.id));
    grid.appendChild(button);
  }
}

function bindControls() {
  $('#btnPlay').addEventListener('click', togglePlay);
  $('#btnStep').addEventListener('click', step);
  $('#btnReset').addEventListener('click', () => reset(state.scenarioId));
  $('#btnAppend').addEventListener('click', appendEntry);
  $('#btnAuto').addEventListener('click', toggleAuto);

  for (const button of document.querySelectorAll('[data-speed]')) {
    button.addEventListener('click', () => {
      state.speed = Number(button.dataset.speed);
      for (const other of document.querySelectorAll('[data-speed]')) {
        other.classList.toggle('active', other === button);
      }
    });
  }

  canvas.addEventListener('click', (event) => {
    const rect = canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    let found = null;

    for (const [id, point] of state.positions) {
      if (Math.hypot(x - point.x, y - point.y) <= state.nodeRadius + 10) {
        found = id;
        break;
      }
    }

    state.selected = found;
    state.lastInspectorSig = null;
    updateInspector(true);
  });

  window.addEventListener('keydown', (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const target = event.target;
    if (target instanceof HTMLElement && target.matches('input, textarea, select')) return;

    if (event.code === 'Space') {
      event.preventDefault();
      togglePlay();
    } else if (event.key === 's' || event.key === 'S') {
      step();
    } else if (event.key === 'r' || event.key === 'R') {
      reset(state.scenarioId);
    } else if (event.key === 'c' || event.key === 'C') {
      appendEntry();
    }
  });

  new ResizeObserver(resize).observe(canvas);
  window.addEventListener('resize', resize);
}

function initialRun() {
  const params = new URLSearchParams(window.location.search);
  const scenarioId = scenarios[params.get('scenario')] ? params.get('scenario') : 'stable';
  const seedValue = Number(params.get('seed'));
  const seed =
    Number.isFinite(seedValue) && seedValue > 0 ? seedValue >>> 0 : null;
  reset(scenarioId, seed);
}

let previousFrame = performance.now();

function frame(now) {
  const delta = Math.min(now - previousFrame, 100);
  previousFrame = now;

  if (state.playing) advance(delta * state.speed);
  draw(now);

  if (now - state.lastPanelAt > 100) updatePanels(now);

  requestAnimationFrame(frame);
}

buildScenarios();
bindControls();
initialRun();
resize();
requestAnimationFrame(frame);
