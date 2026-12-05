# Contributing to QUORUM

Thanks for taking the time to look under the hood. This project is intentionally small; the bar for a change is that it makes the algorithm easier to understand or harder to break.

## Ground rules

1. **No runtime dependencies.** The demo is plain ES modules and the tests use `node --test`. A PR that adds a framework, bundler or package dependency will be asked to justify itself.
2. **No build step.** `index.html` must keep working when served as static files.
3. **Keep the core pure.** `src/core/raft.js` must not read the clock, touch the DOM, use `Math.random` or import from `ui/`.
4. **Add a test for behaviour changes.** Safety properties especially.
5. **Prefer clarity over cleverness.** This is a readable reference implementation, not a code-golf course.

## Local setup

```bash
git clone https://github.com/ajaybe-ops/quorum.git
cd quorum

npm run serve   # http://localhost:4173
npm test        # node --test
npm run check   # syntax-check every module
```

There is nothing to install. Node 20 or newer is required for the test runner and dev server.

## What to work on

- Check open issues labelled `good first issue`.
- Reproduce a bug with a seed and scenario URL, then add a regression test.
- Scenarios are cheap to add and make the lab more useful (asymmetric partitions, clock skew, slow links).
- Documentation fixes are welcome; if the README and the code disagree, the code wins — fix the README and, if needed, the code.

## Adding a scenario

Add an entry to `src/sim/scenarios.js`:

```js
myScenario: {
  id: 'myScenario',
  name: 'Human readable name',
  blurb: 'One sentence shown in the lab.',
  icon: '⌁',
  buildActions(sim) {
    return [
      { at: 2_500, run: () => sim.crash(sim.leader().id) },
    ];
  },
},
```

The picker is generated from the object, so the new scenario appears automatically. If it needs a different fault rate, set `loss` or `latency` at the top level.

## Adding a test

Put cluster-level tests in `test/raft.test.js`, or create a new `*.test.js` file. Use a fixed seed so failures are reproducible:

```js
const sim = new Simulator({ nodeCount: 5, seed: 1234 });
```

If you find a violation, report the seed and the action script. "It failed once" is not a bug report; a seed is.

## Style

- ES modules, semicolons, single quotes, 2-space indentation.
- Name things after the Raft paper (`currentTerm`, `commitIndex`, `matchIndex`, `nextIndex`).
- Comments explain *why*, not *what*.
- Keep functions small enough to test in isolation.
- UI code may use the DOM directly; core and sim code may not.

## Pull requests

- One concern per PR.
- Describe the behaviour change and how you verified it (`npm test`, a seed, a screenshot).
- Update `README.md` or `docs/ARCHITECTURE.md` when you change the public surface.
- Add an entry to `CHANGELOG.md` under "Unreleased".

The PR template has the checklist.

## Reporting bugs

Include:

- the URL (it contains `seed` and `scenario`),
- what you expected,
- what happened,
- browser and OS,
- any console errors.

For security issues, **do not open a public issue** — see [SECURITY.md](SECURITY.md).

By participating, you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).
