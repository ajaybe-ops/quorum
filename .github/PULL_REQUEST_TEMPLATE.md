## What changed

<!-- One or two sentences. What behaviour is different after this PR? -->

## Why

<!-- The problem this solves. Link an issue with "Closes #123" if there is one. -->

## How it was verified

<!-- Be specific: seeds, scenarios, commands, screenshots. -->

- [ ] `npm test` passes (12 tests)
- [ ] `npm run check` passes
- [ ] Checked the demo locally with `npm run serve`

## Checklist

- [ ] No runtime dependencies and no build step were added
- [ ] `src/core/raft.js` still has no clock, DOM or `Math.random` access
- [ ] New behaviour has a test with a fixed seed
- [ ] Docs updated (`README.md`, `docs/ARCHITECTURE.md`, `CHANGELOG.md`) if the public surface changed
- [ ] Commits are focused; the diff does not include unrelated formatting churn

## Screenshots

<!-- For UI changes, before/after images help a lot. Delete this section otherwise. -->
