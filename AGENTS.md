# Working on the AuthZEN gateway

- Install the versions in `.nvmrc` and `package.json`. Run `pnpm audit --audit-level=moderate`, then
  `pnpm install --frozen-lockfile --ignore-scripts`. The gateway has no build step.
- Run `pnpm lint`, `pnpm format:check`, `pnpm typecheck`, `pnpm test` and
  `pnpm exec prek run --all-files` before committing.
  See [Contributing](CONTRIBUTING.md) for CI tests.
- Keep tests offline. Use synthetic users, keys and resources. Never log authorization
  headers, environment keys or user data.
- `pnpm run setup` changes a live Permit environment. Run it only with explicit approval
  for a disposable target. The manual interop tests also require a configured gateway.
- Keep the evaluation and resource search credentials separate. Update the decision examples
  and README if the gateway changes its request or response shape.
