# Security review checklist

Prepared for the owner's review (task MD-S3-05). Reviewed commit: `develop` at `6991be3` plus this branch.
Method: tools run on that tree, the built card and lab page, and a headless browser under a strict Content Security Policy.
Nothing here is a claim of a third-party audit. "Not verified" marks what was only read, not run.

## Summary

| Severity | Finding |
|---|---|
| Medium | F1. The card cannot run under a CSP without `'unsafe-eval'` (KTX2 transcoder). Fixed by MD-S4-02 (no KTX2). |
| Medium | F2. Lab page: HTML injection through a lamp id from a glb chosen by URL (`?debug&glb=`). |
| Medium | F3. Lab page: the Home Assistant address is taken from the URL, stored, and used as the OAuth redirect target. |
| Low | F4. The card needs `style-src 'unsafe-inline'`. |
| Low | F5. The exterior dependencies and the bake's CC0 downloads are not pinned (no lock file, no checksum). |
| Low | F6. `hacs/action@main` is a branch, not a version. |
| Fixed here | CI workflows had no `permissions:` block. |

### Status of the findings (branch feat/engine-polish)

| Finding | Status |
|---|---|
| F1 | Fixed (MD-S4-02): the bake no longer writes KTX2 textures and the viewer has no transcoder, so neither `'unsafe-eval'` nor `worker-src` is needed; the e2e test runs the lab page under `script-src 'unsafe-inline' 'wasm-unsafe-eval'` with `default-src 'none'`. Before: not narrowable. `'wasm-unsafe-eval'` without `'unsafe-eval'` under a `<meta>` CSP (`NARROW=1 npm run test:e2e`): the viewer does not start, the transcoder worker needs `new Function`. `'unsafe-eval'` stays; the e2e test now runs the lab page under the least working policy, documented in [card.md](card.md#content-security-policy). Removing it means dropping KTX2 (JPEG/PNG textures) or a transcoder build without embind eval. |
| F2 | Fixed. `app/debug.js` builds DOM nodes with `textContent` (no `innerHTML`); `?glb=` and `?ext=` accept a same-origin relative path only (`samePath` in `card/src/logic.js`). Tests: `logic.test.js` (samePath), e2e (a lamp id `<img onerror>` stays text; no request to a cross-origin glb). |
| F3 | Fixed. `?hass=` shows the address and a "Connect to <host>" button; nothing is followed or stored on load. The address is stored after the login came back (`auth.data.hassUrl`). Only http(s) origins are accepted (`hassOrigin`). Tests: `logic.test.js`, e2e (no navigation, no request to that host, `localStorage` empty). |
| F4 | Open (accepted: inline style on the lamp dots). |
| F5 | Partly fixed: the bake pins `pyyaml` and `@gltf-transform/cli`. Open: the exterior scripts and the checksums of the CC0 assets. |
| F6 | Fixed. `hacs/action@22.5.0`. |

No secret in history, no known vulnerable dependency, no `unsafeHTML`, no `eval` or `new Function` in the project's own code.

## 1. Dependency audit

- [x] `npm audit` (all dependencies, then `--omit=dev`) in each package, run after `npm ci`:

| Package | Lock file | `npm audit` | `npm audit --omit=dev` |
|---|---|---|---|
| `card/` | `package-lock.json` | found 0 vulnerabilities | found 0 vulnerabilities |
| `engine/` | `package-lock.json` | found 0 vulnerabilities | found 0 vulnerabilities |
| `sources/` | `package-lock.json` | found 0 vulnerabilities | found 0 vulnerabilities |
| `exterior/` | none (`package.json` has no dependencies) | not applicable | not applicable |

Versions in use: `three` 0.170.0, `lit` 3.3.3, `home-assistant-js-websocket` 9.9.0.

- [x] Python (uv inline script dependencies, no lock file): the union of the `bake/madori_bake.py` and
  `exterior/build.py` / `exterior/fetch.py` headers (`pyyaml numpy shapely trimesh mapbox-earcut tifffile pillow pyproj
  scipy networkx requests`) was checked with `uvx pip-audit -r <list>`: "No known vulnerabilities found". This audits the
  versions resolved on the day, not a fixed set, because the exterior scripts pin nothing (F5).

## 2. Card CSP

Test: the built `card/dist/madori-card.js` loaded in a page served with a strict CSP, `<madori-view>` created with
the sample flat, headless Chromium (SwiftShader). The page counts as working when the viewer fires `madori-ready`.

- [x] **No `eval`, no `new Function` in the project's code or its bundle's own modules**: `grep` on the bundle finds neither.
- [x] **Does not need `'unsafe-eval'`: fixed since MD-S4-02** (no KTX2, no transcoder). Before, with
  `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src blob:; connect-src 'self' data: blob:; img-src 'self' data: blob:; style-src 'self'`
  the viewer never becomes ready: `EvalError: Evaluating a string as JavaScript violates ... 'unsafe-eval'`, thrown in the
  Basis Universal transcoder worker (`newFunc` / `craftInvokerFunction`, Emscripten embind).
- [x] **No inline script**: the card is one external module; the policy above had no `'unsafe-inline'` in `script-src`.
- [x] **No CDN, no third-party fetch**: with `connect-src 'self' data: blob:` and no external host the viewer loads. URLs
  in the bundle are comments and XML namespaces. The Meshopt wasm is inlined in the bundle.
- [ ] **Does not need inline styles: fails (F4).** With `style-src 'self'` the browser reports
  "Applying inline style violates ... style-src" (the lamp dots, `card/src/madori-view.js:116`); the card still starts, the dots lose their colour.
- Minimum policy (since MD-S4-02): `script-src 'self' 'wasm-unsafe-eval'; connect-src 'self' data: blob:; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'`.
  Not tested inside Home Assistant itself, which sets no CSP of its own by default.
- The lab page (`app/dist/index.html`) is one file with inline scripts and styles by design; it needs `'unsafe-inline'`.

## 3. Token handling

- [x] **The card stores no token.** `card/src/madori-card.js` gets `hass` from Lovelace and passes `hass.connection` to
  `haSource({connection})` (`sources/ha.js`). No `localStorage`, `sessionStorage`, cookie or IndexedDB use in `card/src`, `engine/src`, `sources/*.js`
  (`grep` for `localStorage|sessionStorage|document.cookie|indexedDB` over those folders finds nothing; the lab page `app/` is covered below).
- [x] **The lab page uses the standard Home Assistant OAuth flow.** `sources/ha.js` calls
  `getAuth` from `home-assistant-js-websocket` 9.9.0: authorization code with PKCE, `redirect_uri` is the page
  itself, the `client_id` is derived from the page origin by the library. For an address from `?hass=` or typed in, no
  `saveTokens`/`loadTokens` is given: the tokens stay in memory. **For the address `madori.json` itself names**, they are kept in
  `localStorage["madori.tokens"]` so the page does not sign in on every visit, as Home Assistant's own frontend does. Any script on
  that origin can read them: serve such a page only from an origin you trust, behind its own login. Revoke from the HA profile.
- What the lab page puts in browser storage:
  - `localStorage["madori.hass"]` = the Home Assistant address (`app/main.js:50`). Not a secret.
  - `sessionStorage` keys from the library, holding the OAuth state nonce for the redirect round trip (`auth.js`, removed after use).
  - `localStorage["madori.tokens"]`, only for a `madori.json` with `hass` (above).
- [x] **Fixed since (status table above): the address came from the URL, F3.** As found: `app/main.js:30` reads `?hass=` before `localStorage`, `:50` stores it,
  `sources/ha.js:25` redirects the browser to `<address>/auth/authorize`. A link to the lab page with `?hass=https://attacker.example`
  sends the visitor to that host's login page, and the address is remembered for the next visit. The library checks
  `state` and the issuing host, so tokens are not leaked to the lab page, but the lab page becomes a redirector, and on the public demo
  host it is a trusted-looking origin. Not verified end to end against a hostile server. Fix idea: ask for confirmation
  before the first redirect to an address that came from the URL, and only store an address the user typed in the form.

## 4. XSS through entity names and attributes

- [x] **No `unsafeHTML`, `unsafeSVG`, `unsafeCSS` or `.innerHTML` in `card/src`** (`grep unsafe` over `card/src engine/src sources app`: none).
- [x] **Lit templating escapes**: entity names (derived from the entity id or `bindings[..].params.name`), scene names, view names
  and toast text are all interpolated as text or attribute values in `card/src/madori-view.js`. The only value put in a `style`
  attribute is a colour built by `rgbCss` from numbers (`Math.round(v * 255)`), which cannot carry markup.
- [x] **Entity attributes from Home Assistant** reach rendering only as numbers: `brightness`, `color_temp_kelvin`, `rgb_color`, `hs_color` in `sources/core.js`.
- [x] **Fixed since (status table above): not clean in the lab page, F2.** As found: `app/debug.js:9` builds a panel with `innerHTML` from the lamp ids (`w.id`) found
  in the glb. The glb URL can be set with `?glb=` (`app/main.js:41`), and `?debug` turns the panel on, so a link
  `...?debug&glb=https://host/x.glb` loads a glb whose lamp id contains markup. The host must allow cross-origin reads. Read from the code, not exploited.
  Fix: build the row with `textContent` (the id is only a label), or drop `?glb=` for non-same-origin URLs.
- `app/main.js:48` assigns a constant string to `innerHTML`: no input, fine.

## 5. Supply chain

- [x] Lock files committed for `card`, `engine`, `sources`; CI uses `npm ci`.
- [x] GitHub Actions are pinned by major version (`actions/checkout@v4`, `setup-node@v4`, `upload-artifact@v4`;
  the new workflows use `codeql-action@v3`, `upload-pages-artifact@v3`, `deploy-pages@v4`).
  Pinning to a commit SHA would be stricter; Dependabot is configured for `github-actions` and `npm`.
- [x] `hacs/action` and `softprops/action-gh-release` are pinned to a commit (F6).
- [x] **Fixed here**: `ci.yml` and `hacs.yml` had no `permissions:`; both now have `contents: read`. `release.yml` keeps `contents: write` (it publishes assets); the Pages workflow has `pages: write` and `id-token: write` only for the deploy.
- [ ] F5. The Python side has no lock file: dependencies are inline `# /// script` lists without versions
  (`exterior/build.py:1-4`, `exterior/fetch.py:1-4`). The bake is pinned since v0.1.0: `pyyaml~=6.0` and `@gltf-transform/cli@4.5.1`
  (its own dependencies still resolve at bake time). The bake also downloads textures and models from
  `api.polyhaven.com` without a checksum (`fetch_model` in `bake/madori_bake.py`). All of this runs on the maintainer's or a user's machine, not in the card.
  Fix: pinned ranges for the exterior scripts, record hashes of the CC0 assets.

## 6. Secrets in history

- [x] `gitleaks detect --source . --log-opts="--all"`: "11 commits scanned ... no leaks found" (about 258 KB scanned).
  Run again on this branch before the push.
- [x] No real domain, coordinates or entity ids in tracked files: the sample is fictional; the only coordinates are a public landmark in the exterior README example,
  and real ones come from a git-ignored `.env`.

## Open items for sign-off

1. F1: done, the KTX2 transcoder path is gone (MD-S4-02).
2. F2 and F3: done.
3. Bake tools pinned for the first release; the exterior scripts and the CC0 hashes stay open (F5, low).

## token.json (optional)

A host may serve `token.json` next to the page so that nobody signs in to Home Assistant a second time. The token then reaches every browser that may open the page, with all the rights of the Home Assistant user that made it. Serve it only behind a login restricted to people who already have those rights, on a path no other site serves, and revoke it in Home Assistant if in doubt. The app sends it only to the address `madori.json` names. Never commit it.
