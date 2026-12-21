# Permit AuthZEN interop gateway

This Fastify server translates [AuthZEN][authzen] requests into [Permit.io PDP][pdp]
decisions. Use it to try a single access check, evaluate several resources in one request,
or search for resources a subject can access.

**Run it on a trusted test network.** The gateway accepts the subject and resource properties
from the caller. It listens on all interfaces and does not authenticate callers.
Anyone who can reach the gateway can request decisions using the configured environments.

## Quick start

Install [Node.js](https://nodejs.org/) at the version in `.nvmrc` and
[pnpm](https://pnpm.io/installation) at the version in `package.json`. With nvm installed,
run these commands from the repository root to check the setup without any credentials.

```sh
nvm install
pnpm audit --audit-level=moderate
pnpm install --frozen-lockfile --ignore-scripts
pnpm test
```

To run the server, copy `.env.example` to `.env` and fill in the keys and URLs. Use a test
environment with a running policy decision point (PDP) for each pair. The example uses two
local PDPs. Change the ports to match your setup. Set `PORT` to override the gateway port (3000).

| Operation                  | PDP address          | Environment API key  |
| -------------------------- | -------------------- | -------------------- |
| Single and batch decisions | `PERMIT_PDP_URL`     | `PERMIT_API_KEY`     |
| Resource search            | `PERMIT_IDP_PDP_URL` | `PERMIT_IDP_API_KEY` |

Keep `.env` local. The gateway sends credentials to the configured PDPs, so use only trusted
addresses. Start the server with `pnpm start`, then check it from a second terminal.

```sh
curl --fail-with-body http://localhost:3000/
```

A response of `{"status":"ok"}` means the server is listening. To check connectivity and
policy, send a decision request using a user key and an action defined in your environment.

## Make a decision

```sh
curl --fail-with-body http://localhost:3000/access/v1/evaluation \
  -H 'Content-Type: application/json' \
  -d '{
    "subject": {"id": "alice"},
    "action": {"name": "can_update_todo"},
    "resource": {
      "type": "todo",
      "id": "task-1",
      "properties": {"ownerID": "alice@example.com"}
    }
  }'
```

An allowed request returns `{"decision":true}`. A denial returns `{"decision":false}`.
Replace the example key `alice` with a user key from your environment.
The gateway checks the `default` tenant.

| POST endpoint                | Request body                      | Response               |
| ---------------------------- | --------------------------------- | ---------------------- |
| `/access/v1/evaluation`      | Subject, action and resource      | One decision           |
| `/access/v1/evaluations`     | Subject, action and `evaluations` | Decisions in order     |
| `/access/v1/search/resource` | Subject, action and resource type | Resource IDs and types |

For a batch, replace the single `resource` with an `evaluations` array such as
`[{"resource":{"type":"todo","id":"task-1"}},{"resource":{"type":"todo","id":"task-2"}}]`.
For search, send `"resource":{"type":"todo"}` and use a subject in the resource search environment.
If the results are unexpectedly empty, check the gateway logs. A failed search also returns
`{"results":[]}`.

## Run the interop examples

Use a **new, disposable Permit environment** for the single and batch decisions.
`pnpm run setup` writes resources, roles, conditions, users and assignments to the
environment selected by `PERMIT_API_KEY`. It does not prepare the resource search environment.
Do not run it against production or an environment containing data you need.

1. Configure `.env` as above. Run `pnpm run setup` once, then wait for the PDP to sync.
2. Start the gateway with `pnpm start`.
3. In a second terminal with Bash, curl and jq, run the [decision examples][cases]. Leave
   `AUTHZEN_PDP_API_KEY` unset when testing the local gateway over HTTP.

```sh
./test.sh http://localhost:3000
```

Remove the disposable environment when finished. See [Contributing](CONTRIBUTING.md)
for local checks and [Security](SECURITY.md) to report a vulnerability.

[authzen]: https://openid.net/wg/authzen/
[pdp]: https://docs.permit.io/concepts/pdp
[cases]: test/decisions.json
