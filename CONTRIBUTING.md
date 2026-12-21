# Contributing

Use the Node.js version in `.nvmrc` and the pnpm version in `package.json`. Run from the
repository root. The project includes [prek](https://prek.j178.dev/) for Git hooks.

```sh
nvm install
pnpm audit --audit-level=moderate
pnpm install --frozen-lockfile --ignore-scripts
pnpm exec prek install
pnpm lint
pnpm format:check
pnpm typecheck
pnpm test
pnpm exec prek run --all-files
```

Node.js runs the gateway directly. The tests run offline and require no Permit account.
For a manual check in a disposable environment, follow the
[interop guide](README.md#run-the-interop-examples).
The setup command writes to the environment. Never commit credentials or copy real request data
into tests.

## Security checks

Run `pnpm audit` to check the lockfile against the registry. If an update changes dependencies,
include `pnpm-lock.yaml` in the same pull request. Keep the examples in the README and
`test/decisions.json` aligned with any changes to request formats.

The weekly security workflow checks dependencies, scans Git history for secrets and counts
open Dependabot pull requests. To check its messages locally, use Node.js 24, Bash and jq.
These tests capture posts locally.

```sh
pnpm exec tsc -p .github/scripts
node --test .github/scripts/*.test.ts
node .github/scripts/slack-previews.ts
```

Generated previews stay in the ignored `.github/scripts/slack-previews/` folder.

## Pull requests

Open a pull request against `main` and describe the behavior you changed and how you tested it.
For security reports, use [the private reporting process](SECURITY.md).
This repository runs from source. Merging a pull request does not publish a package or deploy
a service.
