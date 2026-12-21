# Security policy

## Report a vulnerability

[Report a vulnerability privately][report] using the **Security** tab on GitHub. If
the form is unavailable, contact <support@permit.io>. Keep the report out of public issues,
pull requests and discussions.

Please include the gateway commit, Node.js version, affected endpoint, reproduction steps,
and the expected and actual results. Replace keys, personal information and resource data
with synthetic values. If a key was exposed, revoke it at the provider and replace it in
the affected service.

The maintainers follow up privately to confirm the impact and agree on disclosure timing.
Please keep the details private until a fix is available and the maintainers have coordinated
disclosure with you.

## Supported versions

Security fixes target the current `main` branch. The historical preview tag is not maintained.
If you run a local copy, update the checkout and reinstall from its lockfile.

## Operating the gateway

This sample trusts callers to supply a subject and resource attributes. Restrict it to a trusted
test network. Configure only PDP addresses you control, use HTTPS for remote PDPs, and keep
environment keys out of request bodies, logs and version control.

[report]: https://github.com/permitio/permit-authzen-interop/security/advisories/new
