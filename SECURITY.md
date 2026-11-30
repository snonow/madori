# Security policy

## Reporting a vulnerability

Please report privately through GitHub: **Security**, **Advisories**, **Report a vulnerability** on
[snonow/madori](https://github.com/snonow/madori/security/advisories/new). Do not open a public issue for a vulnerability.

Include the version or commit, what you did, and what happened. A proof of concept helps.

## What to expect

Madori is maintained on a best-effort basis by one person. There is no service level: reports are read as soon as
possible, usually within a few days, and a fix is released when it is ready. You will be credited in the advisory unless you prefer not to be.

## Supported versions

Only the latest release and the `main` branch.

## Scope

In scope: the card and lab page (`card/`, `app/`), the viewer (`engine/`), the sources (`sources/`), the bake and exterior scripts, and the build workflows.
How the card handles credentials and untrusted input is reviewed in [docs/security-review.md](docs/security-review.md).
Out of scope: Home Assistant itself, and the third-party services the scripts download from.
