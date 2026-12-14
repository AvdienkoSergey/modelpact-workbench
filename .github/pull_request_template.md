<!--
Commits follow conventional commits — release-please reads them to decide the
next version and to write the changelog. `feat:` minor, `fix:` patch, a `!`
after the type is a major.
-->

## What this changes

<!-- What a reader gets that they did not have before. One or two sentences. -->

## Why it is right

<!--
What you measured, or the case that goes wrong without it: a failing test, an
answer the check let through, a terminal the panel broke in.
-->

## Checks

<!-- CI runs all of these; running them first is faster than a red PR. -->

- [ ] `npm run typecheck && npm run lint && npm run format:check`
- [ ] `npm test`
- [ ] `npm run build`, if an export moved
- [ ] A behaviour change has a test that goes red without it
