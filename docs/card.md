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
lang: fr            # optional: the language of the labels, as your room names (en, fr); default Home Assistant's
bindings:
  light.living_room_ceiling: light
  light.bedside:
    effect: light
    params: {name: Bedside}
  camera.living_room:  # a camera: its icon at `at`, its field of view on the floor; a tap opens its stream
    effect: camera
    params: {name: Living room, at: [380, 280, 230], look: [60, 40], fov: 80, range: 420}
  binary_sensor.desk_motion:  # a motion sensor: an icon at `at`, its range on the floor; `note` is shown in its sheet
    effect: presence
    params: {name: Desk, at: [20, 530, 120], range: 300}
scenes:
  - {name: Evening, entity: scene.evening}               # a Home Assistant scene
  - {name: Cinema, lights: {light.living_room_ceiling: false, light.bedside: {brightness_pct: 15, color_temp_kelvin: 2200}}}
views:
  Terrace: {position: [0, 300, 160], target: [200, 100, 80]}
quality: {low: false, post: true, pixelRatio: 2}
```

| Option | Required | Meaning |
|---|---|---|
| `glb` | yes | URL of the baked home. |
| `bindings` | yes | `entity_id: effect`, or `entity_id: {effect, params}`. For a light, the key must equal the `entity` of a lamp in the YAML. A `camera` or `presence` binding with `params.at` ([x, y] or [x, y, z] cm, plan axes) is drawn on the plan; `look` [x, y] and `fov` (deg) aim it, `range` (cm) sizes it. |
| `scenes` | no | The dock's buttons, after **All off**. `entity`: anything the card can `turn_on`, typically `scene.*`; or `lights`: `{entity: false}` turns it off, `{entity: {brightness_pct, color_temp_kelvin, hs_color}}` turns it on so (no scene needed in Home Assistant). |
| `lang` | no | Language of the labels (`en`, `fr`). Default: Home Assistant's, else English. Room names come from the YAML. |
| `intro` | no | `true`: open with the flight from the street (needs an exterior). Default off. |
| `views` | no | Camera views merged over the ones baked into the GLB (`position`, `target` in cm, plan axes), for links (`?view=`). |
| `height` | no | CSS height of the card. Default `480px`. |
| `quality` | no | `low` (no post-processing; the screen's own pixel ratio up to 3; default is automatic: touch devices and 4 GB or less), `post` (post-processing), `pixelRatio`. |

`bindings[...].params.name` sets the label of the lamp in the sheet and its accessible name. Without it the label is
built from the entity id (`light.living_room_ceiling` gives "Living room ceiling").

## Effects

`sources/core.js` knows `light`, `glow`, `tint`, `label`, `presence` and `camera`. The card draws:

| Device | In the scene | Tap |
|---|---|---|
| `light` | Its baked light, brightness and colour (colour temperature, `rgb_color`, `hs_color`) following the entity; a dot at the lamp | That lamp's sheet |
| `camera` | An icon at `at`, its field of view as a soft cool sector on the floor | A sheet with its stream (Home Assistant's camera proxy, MJPEG) |
| `presence` | A small icon at `at` (`params.icon`: `motion`, the default, or `leak`), shown even behind a wall or under a sink; it pulses while the sensor is on. `motion` also draws its range on the floor | What it says, and the readings bound to it with `params.of` |
| `label` with `params.at` | A reading with a place of its own: a small icon (`params.icon`: `temperature`, `remote`, `reading`; default its `measure`) | The reading, and those bound to it with `params.of` |

| `fan` (needs `params.at`) | A fan icon, blue while it runs | On/off, speed, oscillation, modes; a 3D model (`height`, `face`) that oscillates while its sheet is open. Bindings with `params.of: <the fan>` join its sheet: `tint` (a switch), `choice` (a select, or a number with `params.options`), `label` (a reading) |

Not drawn yet: `climate`, `cover`, `media_player`, `vacuum`, `switch` and plain sensors (`label`). An entity that is
`unavailable` or `unknown` shows as a dashed dot and its sheet says so.

## The colour wheel

The sheet of a room shows its lit lamps as pins on a disc of colours. A pin carries the lamp's initials; touch it and the lamp is named above the
wheel and on the plan, and the brightness slider drives that lamp alone. Drop a pin on another and they become one, showing how many lamps it
holds, and move together; touch it to see them and take one out. Lamps that already have the same colour start as one pin.

The wheel is `card/src/wheel.js`, one file with no import: another page can use `<madori-wheel>` as it is.

## Using it

- The view opens on the whole flat, framed to fill the screen above the dock (portrait or landscape). The ceiling is off and the
  walls between you and the rooms are cut down to 1 m. The camera is never free ([ADR 8](adr/0008-fixed-camera.md)): no drag,
  pinch or wheel moves it. The angle is the yaml `camera` direction, `camera.elevation` degrees up, turned by one of four
  **viewpoint stops** a quarter turn apart ([ADR 9](adr/0009-window-light-live-sun.md)): a horizontal swipe on the 3D, the turn button
  (top left) or the arrow keys go to the next stop, with a short swing; the overview and the selected room are framed again from there.
- The rooms carry a small label (in a room, its zones do); the floor under the mouse, or under a finger as it presses, is tinted softly.
- **Tap a room**: it is tinted, the camera eases to it and a sheet drives all its lights at once: on/off, brightness, warm to cool
  white, and colour swatches. The lights of a room are the bound lamps inside its `rect` and its zones' (a lamp on a wall goes to the
  nearest rect). The sheet shows the path from the home (**Home** goes back to the overview), the room's zones and its lights as chips;
  lamps with no entity are counted as fixtures not connected.
- **Zones** (yaml `rooms[].in`): a tap in the overview selects the whole room, a tap inside the selected room selects that zone (its own
  framing, tint and lights); the path goes back up.
- **Tap a lamp dot** (or its chip): the same sheet for that lamp only; the path at the top goes back to its room (and zone).
- **Any screen**: the card is laid out by its own size. A phone or a tablet held upright has the dock and the sheets across the bottom; a computer, a
  tablet or a phone on its side has them beside the home, with every room and scene in sight. Keyboard: arrows turn, + and - zoom, Escape goes back.
- **Tap a camera**: its stream. Tap outside the flat, press Escape, × or swipe the sheet down: back to the overview.
- **Room cards** (in the dock, from two rooms with lamps): switch and brightness per room; the card takes the colour of its light.
- **Whites**: Relax, Read, Concentrate and Energise set warmth and brightness in one tap. Scene buttons show the colours they give.
- **The dock** (overview): the time of day (with `exterior.lat`/`lon`: it starts at the real time and moves the sun, the sky and
  the daylight in the flat; the time label goes back to now), **All off** and your scenes.
- Commands go through `light.turn_on` / `turn_off`. The 3D answers at once; sliders send after 120 ms of quiet. Home Assistant gets
  an optimistic state that rolls back if the call fails, with a message saying how many lights did not respond.
- States: loading (with progress), start error (with **Try again**), no lights bound, Home Assistant unreachable (a banner; the
  last known state stays), entity unavailable, camera stream error (with **Try again**).
- With `prefers-reduced-motion` the camera jumps instead of flying.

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
(`?demo`, also the default). Query parameters: `?view=Name` (`Overview` or a room name), `?cam=x,y,z,tx,ty,tz` (cm), `?time=<ISO>` (fixed sun), `?piece=x,y,w,d,h[,z]&name=[&model=]` (cm, plan axes: the volume a piece of furniture would take, centred on x, y, named; `model`, a glb of the same site, Draco and WebP allowed, shows the piece itself in that volume, its long side along the volume's, with a button to turn it; the Draco decoder is `draco/` next to the page), `?noext`, `?intro`, `?place` (pick your flat on the block, see [exterior.md](exterior.md#picking-your-flat-on-the-block)), `?debug` (raw light panel),
`?glb=<path>` (a same-origin relative path only; anything else is ignored), `?low=0|1`, `?post=0|1`, `?dpr=<n>`.

`?hass=<url>` connects to a Home Assistant over its OAuth login; the page then needs a `madori.json` next to it
(`{glb, lang, bindings, scenes, views, exterior, variants}`; `variants`, `{name: glb}`, lists the bakes of the same home to choose from, the one in `glb` included,
and `?variant=<name>` links to one). An address in the link is only shown with a "Connect to <host>" button, never followed on its own;
it is remembered in `localStorage` (`madori.hass`) after the login worked, and a remembered address connects at once.
