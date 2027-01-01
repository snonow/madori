# Safari and iOS

CI runs the standalone page in Playwright WebKit (`card/test/webkit.mjs`, job `webkit`): desktop and iPhone 15 profile, no page error, a non-black canvas, and a draw-rate line in the log. It is the WebKit engine on Linux, not Safari on a phone: it catches syntax, API and shader failures, not iOS memory limits or GPU quirks. Run it locally with `npm run test:webkit` in `card/` (needs the WebKit system libraries: `npx playwright-core install --with-deps webkit`).

If a page does not open in Safari, check before blaming WebGL:

- **A login gate in front of the page.** A reverse proxy with SSO (oauth2-proxy and similar) answers every URL, static ones included, with a redirect to the sign-in page. In Safari that shows as "the page does not load" when the sign-in (a passkey, a cookie on another domain) does not complete. Open the page address with `curl -I`: a `302` to another host is the gate, not Madori.
- **Mime types.** Serve `.html` as `text/html` and `.glb` as `model/gltf-binary`. Defining `types { ... }` in an nginx server block replaces the whole default table, so `.js`, `.json` and `.wasm` lose theirs: list them too, or `include mime.types`.
- **Strict CSP.** The Meshopt decoder needs `wasm-unsafe-eval`; nothing needs `unsafe-eval` (see `docs/card.md`).
- **iOS memory.** Phones take the low-quality path (`pointer:coarse`): no post-processing, half-size light maps. `?low=1&post=0` forces it on a desktop to reproduce.
