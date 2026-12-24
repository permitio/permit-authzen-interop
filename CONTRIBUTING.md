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
open Dependabot pull requests. To test the workflows and their scripts locally, use Node.js 24,
Bash and jq. The tests never call Slack.

```sh
pnpm exec tsc -p .github/scripts
node --test .github/scripts/*.test.ts
```

## Slack messages

The [`slack-notify`](https://github.com/permitio/actions/tree/main/slack-notify) action words
and posts the Slack messages of two workflows:

- `security.yml` posts the findings of the weekly scan and what could not be scanned. When there
  is nothing to report, it posts nothing.
- `ci.yml` posts that `CI` did not pass on `main`.

To change a message, edit the `config` of its step. The README of the action lists the keys.
With `dry-run: true` on the step the action posts nothing, sets the message as its output
`payload`, and fails if the configuration is wrong. The run logs of this repository are public,
so do not print the message of the security scan.

The last step of both jobs posts a short text when the action did not start. Keep its script the
same in both workflows. `slack-steps.test.ts` compares them and checks each `config`.

## Pull requests

Open a pull request against `main` and describe the behavior you changed and how you tested it.
For security reports, use [the private reporting process](SECURITY.md).
This repository runs from source. Merging a pull request does not publish a package or deploy
a service.
