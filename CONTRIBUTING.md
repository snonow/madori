# Contributing

Thanks for helping. Madori is small on purpose: the best change is often a deletion.

- **Bugs and ideas**: open an issue with the template. For a vulnerability, follow [SECURITY.md](SECURITY.md) instead.
- **Pull requests** go to `develop`; `main` is released from it. Keep a PR to one change.
- **Commits**: [Conventional Commits](https://www.conventionalcommits.org) (`feat:`, `fix:`, `docs:`, `chore:`).
- **Tests**: a behaviour change comes with a test that fails before and passes after. Never weaken a test.
- **Never commit** secrets, real coordinates, a real home plan or its entity ids. They stay in your own private repository
  ([ADR 1](docs/adr/0001-public-engine-private-homes.md)). Assets must be CC0 or compatible with the MIT licence.

## Run it

```sh
cd engine && npm ci
cd ../card && npm ci
npm test                      # unit tests
npm run build                 # dist/madori-card.js
npm run build:app             # ../app/dist/index.html, the lab page
npm run test:e2e              # headless Chromium on SwiftShader
npm run test:visual           # 3 fixed views against card/test/ref
cd ../sources && npm ci && npm test
node --test ../exterior/sun.test.js
```

After a deliberate change of the look, refresh the references with `UPDATE=1 npm run test:visual`.
The bake is documented in [docs/bake.md](docs/bake.md).
