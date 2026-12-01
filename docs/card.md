# The card

`custom:madori-card` shows a baked home and lets you control its lights. Source: [`card/src`](../card/src).

## Install

1. HACS, menu, **Custom repositories**: add `https://github.com/snonow/madori`, type **Dashboard**. Install **Madori**.
   HACS downloads `madori-card.js` from the latest GitHub release (`hacs.json`), so a `v*` tag must exist.
   The release workflow builds and attaches it.
2. Copy your baked `.glb` to `/config/www/`. It is then served as `/local/<name>.glb`.
   Files under `www` are served without authentication: do not put anything in them you would not share on your network.
3. Add the card to a dashboard.

## Configuration

```yaml
type: custom:madori-card
glb: /local/home.glb
height: 480px
bindings:
  light.living_room_ceiling: light
  light.bedside:
    effect: light
    params: {name: Bedside}
scenes:
  - {name: Evening, entity: scene.evening}
views:
  Terrace: {position: [0, 300, 160], target: [200, 100, 80]}
quality: {low: false, post: true, pixelRatio: 2}
```

| Option | Required | Meaning |
|---|---|---|
| `glb` | yes | URL of the baked home. |
| `bindings` | yes | `entity_id: effect`, or `entity_id: {effect, params}`. The key must equal the `entity` of a lamp in the YAML. |
| `scenes` | no | Buttons. `entity` is any entity the card can `turn_on`, typically `scene.*`. |
| `views` | no | Camera views merged over the ones baked into the GLB (`position`, `target` in cm, plan axes). Each view becomes a room button. |
| `height` | no | CSS height of the card. Default `480px`. |
| `quality` | no | `low` (no post-processing, smaller pixel ratio; default is automatic: touch devices and 4 GB or less), `post` (post-processing), `pixelRatio`. |

`bindings[...].params.name` sets the label of the lamp in the sheet and its accessible name. Without it the label is
built from the entity id (`light.living_room_ceiling` gives "Living room ceiling").

## Effects

`sources/core.js` knows `light`, `glow`, `tint`, `label` and `presence`. The card only draws `light` today: the lamp
brightness, colour (colour temperature, `rgb_color` or `hs_color`) follow the entity. The others are computed but not
displayed yet.

## Using it

- Tap a lamp or its dot: a sheet with on/off, brightness, colour temperature (2000 to 6500 K) and hue.
  Commands go through `light.turn_on` / `turn_off` and are applied optimistically; a failed call rolls back and shows a toast.
- The room buttons fly the camera; with `prefers-reduced-motion` the camera jumps.
- The view opens on a dollhouse overview: the ceiling is off and the walls between you and the rooms are cut down to 1 m.
  Tap a room to zoom to it, tap outside the flat to go back to the overview. Drag to orbit.
- With `exterior.lat`/`lon` the sky follows the sun (blue by day, a dusk gradient at sunset) and the flat turns dark after
  sunset, lit by its lamps. Without them the view stays at dusk.
- Empty, loading and error states are shown in the card; "Try again" restarts the viewer.

## Authentication

The card receives `hass` from Lovelace and reuses `hass.connection`. It never reads, asks for or stores a token.
The standalone page is different, see [security-review.md](security-review.md#token-handling).

## Content Security Policy

If your Home Assistant sits behind a proxy that sets a CSP, the card needs at least
`script-src 'self' 'wasm-unsafe-eval'; connect-src 'self' data: blob:; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'`
(see [security-review.md](security-review.md#2-card-csp)). `'wasm-unsafe-eval'` is the Meshopt geometry decoder; there is no
`'unsafe-eval'` and no worker since the glb has no KTX2 textures. The card loads nothing from a CDN or any other host.
The e2e test runs the lab page under this policy as a `<meta>` CSP. The lab page is one file and also needs `'unsafe-inline'` for scripts and styles.

## Standalone lab page

`npm run build:app` in `card/` writes one file, `app/dist/index.html`. Next to a `sample-flat.glb` it runs the demo
(`?demo`, also the default). Query parameters: `?view=Name` (`Overview` or a room name), `?cam=x,y,z,tx,ty,tz` (cm), `?time=<ISO>` (fixed sun), `?noext`, `?debug` (raw light panel),
`?glb=<path>` (a same-origin relative path only; anything else is ignored), `?low=0|1`, `?post=0|1`, `?dpr=<n>`.

`?hass=<url>` connects to a Home Assistant over its OAuth login; the page then needs a `madori.json` next to it
(`{glb, bindings, scenes, views}`). An address in the link is only shown with a "Connect to <host>" button, never followed on its own;
it is remembered in `localStorage` (`madori.hass`) after the login worked, and a remembered address connects at once.
