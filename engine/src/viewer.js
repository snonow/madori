// Baked light (ADR 0002) on flat matte materials: diffuse = albedo * sum(map_i * rgb_i * level_i), specular from a baked probe. The daylight
// map is the sky through the windows only; the sun is one live directional light with a shadow map, so its patches follow the time (ADR 9).
// Style A: a dollhouse seen from above, the near walls cut down per pixel, a time-of-day sky; style C (dark) after sunset.
// Render on demand only. Coordinates in this API are the yaml's: cm, x right, y forward, z up.
import * as THREE from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {DRACOLoader} from 'three/addons/loaders/DRACOLoader.js';
import {MeshoptDecoder} from 'three/addons/libs/meshopt_decoder.module.js';
import {EffectComposer, RenderPass, EffectPass, VignetteEffect, SMAAEffect, ToneMappingEffect, ToneMappingMode, BrightnessContrastEffect, HueSaturationEffect} from 'postprocessing';
import {N8AOPostPass} from 'n8ao';
import {sunPosition} from '../../exterior/sun.js';
import {smoothstep, frame, isCut, cutHeight, mood, governor, stepDown, zoomed, ZOOM, fitPiece} from './util.js';

const GRADE = new THREE.Color(1, 0.99, 0.955); // a touch warm, applied to every light (ADR 7)
const CONTACT = 0.5; // low quality has no screen-space occlusion: the baked one deepens the contact shadows instead, by this much
const EXPO = 0.7; // three's AgX runs brighter than Blender's at equal exposure
const LAMP_TINT = 0.55; // share of a lamp's colour kept (the rest is white): 2700 K reads warm without turning the matte palette orange
// yaml (x, y, z) cm <-> three (x, z, -y) m
/*! Meshopt decoder (C) 2016-2022 Arseny Kapoulkine, MIT. All bundled licences: https://github.com/snonow/madori/blob/main/THIRD_PARTY.md */
let dracoLoader; // one for every piece model, made the first time one is asked for (its decoder files are fetched then)
const toThree = p => new THREE.Vector3(p[0], p[2], -p[1]).divideScalar(100);
const fromThree = p => [p.x * 100, -p.z * 100, p.y * 100];
const UP = new THREE.Vector3(0, 1, 0);
const BRIGHTNESS = 0.015, CONTRAST = 0.05, SATURATION = 0.06; // the soft grade (ADR 7): lifted blacks, gentle contrast, a little colour;
// both paths (post chain, plain renderer) apply the same
// plain-renderer path: contrast and saturation right after three's tone mapping (render targets are not tone mapped, so the post path is untouched)
THREE.ShaderChunk.tonemapping_fragment = `#if defined( TONE_MAPPING )
  gl_FragColor.rgb = max(toneMapping( gl_FragColor.rgb ), 0.);
  gl_FragColor.rgb = max((gl_FragColor.rgb + ${BRIGHTNESS.toFixed(3)} - .5) * ${(1 + CONTRAST).toFixed(3)} + .5, 0.);
  gl_FragColor.rgb = mix(vec3(dot(gl_FragColor.rgb, vec3(.2126, .7152, .0722))), gl_FragColor.rgb, ${(1 + SATURATION).toFixed(3)});
#endif`;
// interior materials: the baked maps, plus the sun (the one directional light, shadowed, scaled by uSun: indoors it is set against the baked
// sky, not the exterior clay's fill); the sky fill (hemisphere) belongs to the exterior
const SUN_UNI = {uSun: {value: 0}};
const noExteriorLights = s => {
  Object.assign(s.uniforms, SUN_UNI);
  s.fragmentShader = 'uniform float uSun;\n' + s.fragmentShader.replace('#include <lights_fragment_begin>', THREE.ShaderChunk.lights_fragment_begin
    .replaceAll('RE_Direct( directLight,', 'directLight.color *= uSun; RE_Direct( directLight,').replace('#if ( NUM_HEMI_LIGHTS > 0 )', '#if 0'));
};
const ease = t => t < .5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
// sky gradients (sRGB: horizon, zenith) and the section cap (linear) of the three moods; dusk is style A, night style C
const SKY = {dusk: ['#bfaaa2', '#262c44'], day: ['#f4f2ee', '#bfd3e8'], night: ['#121624', '#020306']};
const CAP = {dusk: [0.07, 0.066, 0.064], day: [0.12, 0.115, 0.11], night: [0.02, 0.02, 0.022]}; // a soft warm poche, as an architect's section
// the sky through the windows by sun elevation (deg): its baked map is scaled so the brightest window-lit room has a set median at level 1 (a
// clear day, the sun 25 degrees up or more; 1.3: a day reads bright); a dim city glow at night; DUSK without a sun position
const skyLevel = el => Math.max(0.004, 1.3 * smoothstep(-7, 25, el) ** 1.5), DUSK = 0.05;
const SUN_IN = 3.2; // the sun indoors, against that sky: a sun patch on the floor reads several times brighter than the rest of the room
// what the dollhouse cuts: walls (inside faces 'plaster', outside faces 'shell') and their openings, never furniture; a home adds the materials
// of what clads its walls (yaml style.cut: wall tiles)
const CUT = new Set(['plaster', 'shell', 'frame', 'curtain', 'rail', 'glass']);
// vW: the world position, in the vertex and fragment shaders (once, several patches may ask)
const worldPos = s => {
  if (s.vertexShader.startsWith('varying vec3 vW;')) return;
  s.vertexShader = 'varying vec3 vW;\n' + s.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
#ifdef USE_INSTANCING
vW = (modelMatrix * instanceMatrix * vec4(transformed, 1.)).xyz;
#else
vW = (modelMatrix * vec4(transformed, 1.)).xyz;
#endif`);
  s.fragmentShader = 'varying vec3 vW;\n' + s.fragmentShader;
};
// cheap procedural detail on the real colours (ADR 7), in world space (m). uPat: 0 none, 1 planks, 2 grain, 3 tiles, 4 weave, 5 ribs, 6 reed.
// Lines are antialiased and fade out before they get thinner than a pixel, so the overview does not shimmer.
const PATTERNS = {planks: 1, grain: 2, tiles: 3, weave: 4, ribs: 5, reed: 6};
const DETAIL = `uniform float uPat;
float h1(vec2 p){return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);}
float vn(vec2 p){vec2 i = floor(p), f = fract(p); f *= f * (3. - 2. * f);
  return mix(mix(h1(i), h1(i + vec2(1., 0.)), f.x), mix(h1(i + vec2(0., 1.)), h1(i + 1.), f.x), f.y);}
float groove(float p, float w){float d = abs(fract(p + .5) - .5), fw = fwidth(p); return (1. - smoothstep(w * .5, w * .5 + fw, d)) * clamp(1.5 - fw / w, 0., 1.);}
vec3 detail(vec3 P){
  vec3 N = normalize(cross(dFdx(P), dFdy(P)));
  vec2 q = abs(N.y) > .5 ? P.xz : abs(N.x) > abs(N.z) ? P.zy : P.xy;
  if (uPat < 1.5) { // 18 cm boards along x, joints staggered every 1.2 m, a tone per board, grain along it
    float row = floor(q.y / .18), x = q.x / 1.2 + h1(vec2(row, 7.)), lines = max(groove(q.y / .18, .02), groove(x, .003));
    return vec3((.9 + .2 * h1(vec2(row, floor(x)))) * (.94 + .12 * vn(vec2(q.x * 3., q.y * 60.))) * (1. - .4 * lines));
  }
  if (uPat < 2.5) return vec3(.94 + .12 * vn(vec2(q.x * 4., q.y * 50.)));
  if (uPat < 3.5) { // 30 cm tiles, light grout
    float lines = max(groove(q.x / .3, .02), groove(q.y / .3, .02));
    return vec3((.97 + .06 * h1(floor(q / .3))) * (1. - .25 * lines));
  }
  if (uPat > 5.5) { // woven vinyl: fine uneven streaks along x, fading to a plain tone before they get thinner than a pixel
    float n = .65 * vn(vec2(q.x * 3., q.y * 110.)) + .35 * vn(vec2(q.x * 9. + 5., q.y * 260.));
    return vec3(1. + .36 * (n - .5) * clamp(1.6 - fwidth(q.y * 110.), .25, 1.));
  }
  if (uPat > 4.5) return vec3(1. - .3 * step(abs(N.y), .5) * groove(q.x / .045, .25)); // vertical ribs every 4.5 cm
  float f = clamp(1.5 - fwidth(q.x * 250.), 0., 1.);
  return vec3((.96 + .08 * vn(q * 25.)) * (1. - .08 * f * (.5 + .5 * sin(q.x * 1571.) * sin(q.y * 1571.))));
}
`;
// the section, as isCut in util.js: vW is the world position; back faces seen through the cut are painted as a flat cap, and so are the wall
// tops under the ceiling (baked dark: the ceiling covers them). The cut edge is antialiased: cutA is the pixel's coverage, turned into MSAA
// samples by alpha to coverage (the material's alphaToCoverage), so the edge is as smooth as a geometric one.
const cutShader = (u, cap) => s => {
  Object.assign(s.uniforms, u);
  worldPos(s);
  s.fragmentShader = 'uniform vec4 uCutBox;uniform vec2 uCutDir;uniform float uCutY;uniform float uTop;uniform vec3 uCap;\n' + s.fragmentShader
    .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
  vec2 q = vW.xz + uCutDir * .6;
  float cutD = min(min(vW.y - uCutY, min(q.x - uCutBox.x, q.y - uCutBox.y)), min(uCutBox.z - q.x, uCutBox.w - q.y)); // > 0: cut away
  float cutA = clamp(.5 - cutD / max(fwidth(cutD), 1e-5), 0., 1.);
  if (cutA == 0.) discard;`)
    .replace('#include <opaque_fragment>', '#include <opaque_fragment>\ngl_FragColor.a *= cutA;' + (cap ? '\nif (!gl_FrontFacing || vW.y > uTop) gl_FragColor.rgb = uCap;' : ''));
};

/**
 * createViewer({canvas, glbUrl, exterior, quality: {low, post, pixelRatio, adaptive}, onProgress(0..1)}) -> Promise<viewer>
 * viewer: lamps [{id, entity, position}], lights [{id, lamp, on, intensity, rgb}], views {name: {position, target}} (Overview, one per room, then the glb's),
 *   setLight(id, {on, intensity, rgb}), setPost(on), pick(x, y) -> lampId|null, roomAt(x, y) -> view name, project(pos) -> {x, y, inside (the screen), visible (and not behind anything)}
 *   (visible: in frame and not behind a wall), flyTo({position, target}, ms), onRender(cb), dispose().  x, y are canvas pixels.
 *   rooms [{name, rect, parent?}] (parent: the room a zone belongs to), focus(room|null, {insets: {top, right, bottom, left} px kept clear, ms})
 *   -> Promise (frames the room with its zones, or the whole flat, in the rest of the screen), highlight(room|null, {hover}) (an edge around its
 *   floors; hover: the fainter one), zoom (0.6..2.5, read by focus), stop + turn(1|-1) (the viewpoint stop, a quarter turn; focus again to fly there), clay (true: every surface
 *   grey, the light alone), addArea({at: [x, y] cm, range: cm, look?: [x, y],
 *   fov?: deg, rgb}) -> {set(active)} (a soft sector on the floor: a camera's field of view, a motion sensor's range), sunOn,
 *   placeAt(x, y) -> offset [x, y] cm|null (moves the exterior so the flat sits where the pixel hits it: picking one's flat on the block).
 *   camera {position, target} (cm). No gesture moves the camera: only focus, flyTo and intro do (ADR 8).
 *   exterior (optional) {glb?, offset: [x, y] cm (where the exterior's origin sits in the flat), floor: m above the street, rotation: deg
 *     clockwise from north of the flat's +y, lat, lon, time?: ISO string (fixed sun), street?: view, neighbours?: [[x, y, w, d] cm] (the units
 *     beside the flat in its building)}. lat/lon alone (no glb) drive the sky and night style.
 *   exteriorReady: Promise<boolean> (the exterior loads after the first frame; false = none or failed), intro() -> Promise (street -> overview,
 *   any input skips it, reduced motion jumps), flying, setTime(date|null), sun {elevation, azimuth},
 *   quality {post, dpr} + onQuality(cb) (steps down by itself when the camera moves under 30 fps for 2 s; adaptive = false stops that), fps, bench(ms) -> {fps, frames}.
 * Rejects with a readable Error when the glb is not what the bake makes or the first frame is black.
 */
export async function createViewer({canvas, glbUrl, exterior, quality = {}, onProgress}) {
  // low (phones, <= 4 GB): no post-processing, half-size reflection probe; auto unless asked. Without post a phone draws at its own pixel
  // ratio (up to 3: rendering is on demand, a still frame costs one draw); the post chain stops at 2.
  const low = quality.low ?? (matchMedia('(pointer:coarse)').matches || (navigator.deviceMemory || 8) <= 4);
  let post = quality.post ?? !low;
  const r = new THREE.WebGLRenderer({canvas, antialias: true, powerPreference: 'high-performance'});
  r.toneMapping = THREE.AgXToneMapping; // low quality; the post path tone-maps in the composer
  let dpr = quality.pixelRatio ?? Math.min(devicePixelRatio, low ? 3 : 2);
  r.setPixelRatio(dpr);
  const scene = new THREE.Scene();
  // the sky: a vertical gradient drawn behind everything (horizon at the bottom), its horizon colour is also the fog of the exterior
  const skyTex = Object.assign(new THREE.DataTexture(new Uint8Array(16), 1, 4), {colorSpace: THREE.SRGBColorSpace, magFilter: THREE.LinearFilter, minFilter: THREE.LinearFilter});
  scene.background = skyTex;
  scene.fog = new THREE.Fog(0, 30, 250);
  const cam = new THREE.PerspectiveCamera(45, 1, 0.05, 600);
  // no free camera (ADR 8): no gesture moves it; it only flies between the framings the viewer computes (the overview, a room)
  let camVer = 0; // bumped on every camera move: the hotspot occlusion cache
  const ctl = {target: new THREE.Vector3(), update() {cam.lookAt(this.target); camVer++; draw();}};

  // post-processing: N8AO, vignette, AgX, a touch of contrast and colour, then SMAA (the lamps glow with sprites, on every quality level)
  const composer = new EffectComposer(r, {frameBufferType: THREE.HalfFloatType});
  const ao = new N8AOPostPass(scene, cam, 1, 1);
  Object.assign(ao.configuration, {aoRadius: 0.35, distanceFalloff: 0.4, intensity: 2, gammaCorrection: false});
  composer.addPass(new RenderPass(scene, cam));
  composer.addPass(ao);
  composer.addPass(new EffectPass(cam, new VignetteEffect({offset: 0.3, darkness: 0.5}), new ToneMappingEffect({mode: ToneMappingMode.AGX}),
    new BrightnessContrastEffect({brightness: BRIGHTNESS, contrast: CONTRAST}), new HueSaturationEffect({saturation: SATURATION})));
  composer.addPass(new EffectPass(cam, new SMAAEffect()));
  const listeners = new Set(), qlisteners = new Set();
  let adaptive = quality.adaptive ?? true;
  const gov = governor(() => {
    const q = stepDown({post, dpr});
    if (!adaptive || !q) return;
    post = q.post;
    if (q.dpr !== dpr) {dpr = q.dpr; r.setPixelRatio(dpr); resize();}
    qlisteners.forEach(f => f({post, dpr}));
  });
  const cutU = {uCutBox: {value: new THREE.Vector4()}, uCutDir: {value: new THREE.Vector2()}, uCutY: {value: 1e3}, uTop: {value: 1e3}, uCap: {value: new THREE.Color()}};
  let flat = null; // the flat's box (m), once loaded
  const nbs = new THREE.Group(); // the neighbouring units, as high as the section
  const draw = () => {
    if (flat) { // the section follows the camera
      const d = ctl.target.clone().sub(cam.position);
      cutU.uCutDir.value.set(d.x, d.z).normalize();
      cutU.uCutY.value = cutHeight(cam.position.y, flat.min.y, flat.max.y);
      for (const n of nbs.children) n.scale.y = Math.max(0.01, Math.min(flat.max.y, cutU.uCutY.value) - flat.min.y);
    }
    // the composer turned the renderer's autoClear off: without this clear, a second draw in the same frame (a camera move, a resize) kept
    // the first one's depth, and most of the flat failed the depth test and vanished (the owner's recording, the old visual refs)
    if (post) composer.render(); else {r.clear(); r.render(scene, cam);}
    listeners.forEach(f => f());
  };
  // the governor times only back-to-back frames of a moving camera: a fan (about 20 fps by design) or a dragged slider is not a slow device
  const moved = () => {if (adaptive) gov.tick(performance.now());};
  const resize = () => {
    const w = canvas.clientWidth || innerWidth, h = canvas.clientHeight || innerHeight;
    r.setSize(w, h, false); composer.setSize(w, h); cam.aspect = w / h; cam.updateProjectionMatrix(); draw();
  };
  addEventListener('resize', resize);
  const lost = e => {e.preventDefault(); onLost?.(new Error('WebGL context lost (the GPU ran out of memory or the tab was in the background). Reload the page.'));};
  let onLost;
  canvas.addEventListener('webglcontextlost', lost);

  const gltf = await new Promise((ok, no) => new GLTFLoader().setMeshoptDecoder(MeshoptDecoder)
    .load(glbUrl, ok, e => onProgress?.(e.lengthComputable ? e.loaded / e.total : 0.5), no));
  onProgress?.(1);
  const m = gltf.asset.extras?.madori;
  if (!m) throw new Error('This glb has no madori light maps (asset.extras.madori): it was not built by the bake, or by an older one.');
  const cuts = new Set([...CUT, ...(m.cut ?? [])]);
  const nTex = gltf.parser.json.textures?.length || 0;
  if (m.base) throw new Error('This glb was baked by an older Madori (its daylight came through the walls): bake it again with this version.');
  for (const [what, t] of [['daylight', m.daylight], ['env', m.env], ...Object.entries(m.lamps).map(([id, l]) => ['lamp ' + id, l])]) {
    if (!(t?.texture >= 0 && t.texture < nTex)) throw new Error(`The glb lacks the ${what} light map (texture ${t?.texture} of ${nTex}).`);
  }
  // 8-bit sRGB images hold linear light; no mipmaps, so lightmap islands do not bleed into each other
  const half = t => {
    const im = t.image, c = document.createElement('canvas');
    c.width = im.width >> 1; c.height = im.height >> 1;
    c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
    t.image = c; t.needsUpdate = true;
    im.close?.();
    return t;
  };
  const opts = {colorSpace: THREE.SRGBColorSpace, generateMipmaps: false, minFilter: THREE.LinearFilter};
  const tex = async (i, full) => { // full size on phones too for the light maps (ADR 9): only the reflection probe is halved there
    const t = await gltf.parser.getDependency('texture', i);
    return Object.assign(low && !full ? half(t) : t, opts);
  };
  // the lamps' maps are grey: three of them share one texture, one per channel, so phones keep them at full size (a third of the memory)
  const pack = async ids => {
    const ims = await Promise.all(ids.map(i => gltf.parser.getDependency('texture', i).then(t => t.image)));
    const [out, one] = [0, 1].map(() => Object.assign(document.createElement('canvas'), {width: Math.max(...ims.map(i => i.width)), height: Math.max(...ims.map(i => i.height))}));
    const g = out.getContext('2d'), o = one.getContext('2d');
    g.fillStyle = '#000'; g.fillRect(0, 0, out.width, out.height);
    g.globalCompositeOperation = 'lighter';
    ims.forEach((im, ch) => { // keep one channel of each grey map and add them up: composited by the browser, no pixel loop
      o.globalCompositeOperation = 'copy'; o.drawImage(im, 0, 0, one.width, one.height);
      o.globalCompositeOperation = 'multiply'; o.fillStyle = ['#f00', '#0f0', '#00f'][ch]; o.fillRect(0, 0, one.width, one.height);
      g.drawImage(one, 0, 0);
      im.close?.();
    });
    return Object.assign(new THREE.CanvasTexture(out), opts, {magFilter: THREE.LinearFilter, flipY: false});
  };
  // rows: the daylight (the sky through the windows), then one per lamp; k = uniform suffix; a lamp reads channel `ch` of packed texture `p`
  const rows = [{k: 'D', id: 'daylight', ...m.daylight}, ...Object.entries(m.lamps).map(([id, l], i) => ({k: i, id, p: i / 3 | 0, ch: 'rgb'[i % 3], ...l}))];
  const lightOf = id => rows.find(w => w.id === id);
  const uni = {uAlbedo: {value: 1}, uFill: {value: 0}, uClay: {value: 0}, uContact: {value: low ? CONTACT : 0}, tD: {value: await tex(m.daylight.texture, true)}};
  // the ambient occlusion (absent from older bakes) is one more grey map: it takes the next free channel
  const lampRows = rows.slice(1), n = lampRows.length, grey = [...lampRows, ...(m.ao ? [{p: n / 3 | 0, ch: 'rgb'[n % 3], ...m.ao}] : [])];
  const packs = [...new Set(grey.map(w => w.p))];
  for (const p of packs) uni['tP' + p] = {value: await pack(grey.filter(w => w.p === p).map(w => w.texture))};
  for (const w of rows) {
    uni['c' + w.k] = {value: new THREE.Vector3()};
    w.on = true; w.level = w.level ?? 1;
    w.lamp = !!w.rgb;
    w.rgb = w.rgb ? new THREE.Color().setRGB(...w.rgb) : new THREE.Color(1, 1, 1);
  }
  // MeshStandardMaterial keeps normal map, roughness and the probe; the baked sum replaces its lightmap lookup
  const mix = ['cD*texture2D(tD,uv).rgb', ...lampRows.map(w => `c${w.k}*p${w.p}.${w.ch}`)].join('+');
  const aoOf = m.ao ? `min(1.,p${grey[n].p}.${grey[n].ch}*${m.ao.gain.toFixed(4)})` : '1.';
  const decl = 'uniform sampler2D tD;uniform vec3 cD;' + packs.map(p => `uniform sampler2D tP${p};`).join('') + lampRows.map(w => `uniform vec3 c${w.k};`).join('') +
    `uniform float uAlbedo;uniform float uFill;uniform float uClay;uniform float uContact;vec3 mixLM(vec2 uv){${packs.map(p => `vec3 p${p}=texture2D(tP${p},uv).rgb;`).join('')}float ao=${aoOf};return (${mix})*mix(1.,ao,uContact)+vec3(uFill*(1.-uClay)*ao);}\n`;
  THREE.ShaderChunk.lights_fragment_maps = THREE.ShaderChunk.lights_fragment_maps
    .replace('texture2D( lightMap, vLightMapUv )', 'vec4( mixLM( vLightMapUv ), 1. )')
    .replace('iblIrradiance += getIBLIrradiance( geometryNormal );', ''); // the probe is for reflections only
  // uAlbedo darkens the matte colours at night (style C): the lamps become the main light
  // uPat: this material's pattern (a uniform per material: one program for all)
  const patch = (s, uPat) => {
    Object.assign(s.uniforms, uni, {uPat});
    worldPos(s);
    s.fragmentShader = decl + DETAIL + s.fragmentShader.replace('#include <color_fragment>',
      '#include <color_fragment>\ndiffuseColor.rgb *= uAlbedo;\nif (uPat > .5) diffuseColor.rgb *= detail(vW);\ndiffuseColor.rgb = mix(diffuseColor.rgb, vec3(.6), uClay);');
    noExteriorLights(s);
  };
  const cutPatch = cutShader(cutU, true), glassPatch = cutShader(cutU, false);
  const pmrem = new THREE.PMREMGenerator(r);
  // halo: a soft additive sprite on each lit bulb, cheaper than a bloom pass and on every quality level
  const gc = document.createElement('canvas'); gc.width = gc.height = 64;
  const gx = gc.getContext('2d'), gr = gx.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, '#fff'); gr.addColorStop(0.2, 'rgba(255,255,255,.35)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  gx.fillStyle = gr; gx.fillRect(0, 0, 64, 64);
  const glow = new THREE.CanvasTexture(gc), halo = new THREE.Group();
  const env = pmrem.fromEquirectangular(Object.assign(await tex(m.env.texture), {mapping: THREE.EquirectangularReflectionMapping})).texture;
  const fixtures = {}, halos = {}, lamps = [], solids = [], walls = new THREE.Box3(); // solids: what hides a hotspot; walls: the flat's box
  gltf.scene.updateMatrixWorld();
  gltf.scene.traverse(o => {
    if (o.isLight) { // the lamp nodes stay (bindable) but the baked maps do the lighting
      o.visible = false;
      const id = o.userData.id ?? o.name.replace(/^lamp_/, '');
      lamps.push({id, entity: o.userData.entity || '', position: fromThree(o.getWorldPosition(new THREE.Vector3()))});
    }
    if (!o.isMesh) return;
    if (!o.name.startsWith('fixture_') && o.material.name !== 'glass' && !o.geometry.attributes.uv) throw new Error(`Mesh ${o.name} has no light map UV (TEXCOORD_0): bake it again with this version.`);
    if (o.name.startsWith('fixture_')) {
      o.material = new THREE.MeshBasicMaterial({fog: false});
      fixtures[o.name.slice(8)] = o.material;
      o.geometry.computeBoundingSphere();
      const h = halos[o.name.slice(8)] = new THREE.Sprite(new THREE.SpriteMaterial({map: glow, blending: THREE.AdditiveBlending, depthWrite: false, fog: false}));
      h.position.copy(o.geometry.boundingSphere.center).applyMatrix4(o.matrixWorld); h.scale.setScalar(0.9); // meshopt quantizes: the node scales
      halo.add(h);
      return;
    }
    const s = o.material;
    s.envMap = env; s.envMapIntensity = m.env.gain * EXPO; s.fog = false; // the fog is for the exterior
    if (s.name === 'glass') {s.depthWrite = false; s.onBeforeCompile = st => {noExteriorLights(st); glassPatch(st);}; s.customProgramCacheKey = () => 'madori-glass'; return;}
    // the outside of the walls ('shell') and furniture faces pressed against a wall ('cap', seen only through the cut) are outside the bake:
    // lit like the exterior clay, by the sky fill and the sun
    if (s.name === 'cap') {s.envMap = null; return;}
    solids.push(o);
    o.castShadow = true; o.receiveShadow = s.name !== 'shell'; // the sun comes in through the windows only
    if (s.name === 'plaster' || s.name === 'shell') walls.expandByObject(o);
    const cut = cuts.has(s.name);
    if (cut) Object.assign(s, {side: THREE.DoubleSide, alphaToCoverage: true});
    if (s.name === 'shell') {
      s.envMap = null;
      s.onBeforeCompile = cutPatch;
      s.customProgramCacheKey = () => 'madori-shell';
      return;
    }
    s.lightMap = uni.tD.value; s.lightMap.channel = 0;
    const uPat = {value: PATTERNS[m.patterns?.[s.name]] ?? 0};
    s.onBeforeCompile = cut ? st => {patch(st, uPat); cutPatch(st);} : st => patch(st, uPat);
    s.customProgramCacheKey = () => cut ? 'madori-cut' : 'madori';
  });
  scene.add(halo);
  for (const [id, l] of Object.entries(m.lamps)) if (l.at && !lamps.some(q => q.id === id)) lamps.push({id, entity: l.entity, position: l.at}); // a bar light is no glTF light
  flat = walls.isEmpty() ? new THREE.Box3().setFromObject(gltf.scene) : walls; // the walls: a prop may stick out (the cut and the plinth follow the walls)
  cutU.uTop.value = flat.max.y - 0.005;
  cutU.uCutBox.value.set(flat.min.x + 0.2, flat.min.z + 0.2, flat.max.x - 0.2, flat.max.z - 0.2);
  scene.add(gltf.scene);

  // dollhouse views: the overview looks along the yaml camera turned by the current stop (four stops a quarter turn apart: a swipe or the turn
  // control goes to the next), from camera.elevation degrees up (default 55); then one view per room, then the yaml's own views
  const look0 = [m.camera.look[0] - m.camera.at[0], m.camera.look[1] - m.camera.at[1]], el = m.camera.elevation ?? 55;
  let stop = 0, look = look0;
  // a room (or the flat) is framed by its floor and the first 1.2 m of its walls: what the cut leaves from above. A rect with `parent` is a zone
  // of that room (home -> rooms -> zones -> devices): the room is the box of its own rect and its zones'
  const rooms = (m.rooms ?? []).map(({name, rect, in: parent}) => ({name, rect, ...(parent ? {parent} : {})}));
  const rectsOf = name => rooms.filter(rm => rm.name === name || rm.parent === name).map(rm => rm.rect);
  const boxOf = rs => {
    const x0 = Math.min(...rs.map(q => q[0])), y0 = Math.min(...rs.map(q => q[1]));
    return [x0, y0, Math.max(...rs.map(q => q[0] + q[2])) - x0, Math.max(...rs.map(q => q[1] + q[3])) - y0];
  };
  const flatRect = [flat.min.x * 100, -flat.max.z * 100, (flat.max.x - flat.min.x) * 100, (flat.max.z - flat.min.z) * 100];
  const fit = (rect, {top = 0, right = 0, bottom = 0, left = 0} = {}) => {
    const w = canvas.clientWidth || innerWidth, h = canvas.clientHeight || innerHeight, [x, y, rw, rd] = rect, z = flat.min.y * 100, pts = [];
    for (const px of [x, x + rw]) for (const py of [y, y + rd]) for (const pz of [z, z + 120]) pts.push([px, py, pz]);
    return frame(pts, look, {el, fov: cam.fov, aspect: w / h, region: [-1 + 2 * left / w, -1 + 2 * bottom / h, 1 - 2 * right / w, 1 - 2 * top / h]});
  };
  const views = {...m.views};
  const frameAll = () => Object.assign(views, {Overview: fit(flatRect)}, Object.fromEntries(rooms.map(rm => [rm.name, fit(boxOf(rectsOf(rm.name)))])));
  frameAll();
  const set = ({position, target}) => {cam.position.copy(toThree(position)); ctl.target.copy(toThree(target)); ctl.update();};
  set(views.Overview);
  // the selected room: a thin accent edge around its floors; the room under the pointer (hover, press): a fainter one. Never a fill: a veil on
  // the floor reads as a light coming on, at night most of all
  const edgeGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), EDGE = 0.035; // m
  const tinter = opacity => {
    const mat = new THREE.MeshBasicMaterial({color: '#0a84ff', transparent: true, opacity, depthWrite: false, fog: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -4});
    const g = new THREE.Group();
    scene.add(g);
    return rs => {
      g.clear();
      for (const [x, y, w, d] of rs) {
        const W = w / 100, D = d / 100, c = toThree([x + w / 2, y + d / 2, flat.min.y * 100 + 1]);
        for (const [sx, sz, dx, dz] of [[W, EDGE, 0, (D - EDGE) / 2], [W, EDGE, 0, (EDGE - D) / 2], [EDGE, D, (W - EDGE) / 2, 0], [EDGE, D, (EDGE - W) / 2, 0]]) {
          const t = new THREE.Mesh(edgeGeo, mat);
          t.renderOrder = 1; t.userData.treatAsOpaque = true; // N8AO: a flat mark on the floor, not a transparent layer to blend (that path smears the frame)
          t.scale.set(sx, 1, sz); t.position.set(c.x + dx, c.y, c.z + dz);
          g.add(t);
        }
      }
      draw();
    };
  };
  const tintSel = tinter(0.8), tintHover = tinter(0.4);
  // device areas: a soft sector on the floor, brightest at the device (the halo texture, centred on the sector's apex)
  const areas = new THREE.Group();
  scene.add(areas);

  const sunOn = exterior?.lat != null && exterior?.lon != null; // the sun drives the daylight map, the sky and the night style; without it, dusk
  let md = mood(0), skyK = DUSK;

  const apply = () => {
    const tint = (k, i) => new THREE.Color(k.dusk[i]).lerp(new THREE.Color(k.day[i]), md.day).lerp(new THREE.Color(k.night[i]), md.night);
    const hor = tint(SKY, 0), top = tint(SKY, 1), px = skyTex.image.data;
    [hor, hor.clone().lerp(top, 0.2), hor.clone().lerp(top, 0.55), top].forEach((c, i) => {const o = c.getRGB({}, THREE.SRGBColorSpace); px.set([o.r * 255, o.g * 255, o.b * 255, 255], i * 4);});
    skyTex.needsUpdate = true;
    scene.fog.color.copy(hor);
    cutU.uCap.value.setRGB(...CAP.dusk).lerp(new THREE.Color(...CAP.day), md.day).lerp(new THREE.Color(...CAP.night), md.night);
    uni.uAlbedo.value = 1 - 0.25 * md.night;
    uni.uFill.value = 0.24 + 0.06 * md.night; // a soft floor of light so the furniture reads with the lamps off and in rooms without a window
    for (const w of rows) {
      const on = (w.on ? w.level : 0) * (w.id === 'daylight' ? skyK : 1); // the daylight comes in through the windows only: a room no window sees stays dark
      // whites keep LAMP_TINT of their colour; a real colour (red, blue: saturated) keeps nearly all of it, so it reads as that colour
      const hi = Math.max(w.rgb.r, w.rgb.g, w.rgb.b, 1e-3), sat = 1 - Math.min(w.rgb.r, w.rgb.g, w.rgb.b) / hi;
      const c = new THREE.Color(1, 1, 1).lerp(w.rgb, LAMP_TINT + 0.4 * smoothstep(0.85, 1, sat));
      uni['c' + w.k].value.set(c.r * GRADE.r, c.g * GRADE.g, c.b * GRADE.b).multiplyScalar(on * w.gain * EXPO * Math.PI); // irradiance = pi * baked radiance
      if (fixtures[w.id]) on ? fixtures[w.id].color.copy(c).multiplyScalar(8 + 8 * on) : fixtures[w.id].color.setScalar(0.35); // HDR: the bulb
      // reads white-hot; off, a shade is white paper or glass in the shade, not a black hole
      if (halos[w.id]) halos[w.id].material.color.copy(c).multiplyScalar(on * (0.6 + 1.4 * md.night));
    }
    draw();
  };
  // exterior: a glb in metres (+X east, +Y up, north = -Z, origin at its lat/lon). Placed so its origin sits at `offset` in the flat, `floor` m below the
  // flat's floor, turned by `rotation`. Lit by the sun and a sky fill. The sun is the one shadow map (ADR 9): cast by the flat itself (so it only
  // comes in through the windows), by the buildings around at their real height and by the trees (layer 1: they cast, nobody sees them), and
  // received by the flat only (the clay massing stays quiet). The interior ignores the sky fill (the outside of the walls, 'shell', takes it).
  const rot = THREE.MathUtils.degToRad(exterior?.rotation ?? 0);
  const origin = exterior ? toThree([...(exterior.offset ?? [0, 0]), -(exterior.floor ?? 0) * 100]) : null;
  const sun = {elevation: 45, azimuth: 180};
  let clock = exterior?.time ? new Date(exterior.time) : null;
  const sunLight = new THREE.DirectionalLight(), sky = new THREE.HemisphereLight();
  const fill = (day, night) => { // the sky fill, also without a sun (then a dusk): the clay stays a soft light volume, dimmer at night
    sky.intensity = (1.3 + 0.5 * day) * (1 - 0.8 * night) * EXPO * Math.PI; // three divides by pi in the diffuse term
    sky.color.setRGB(0.62 + 0.3 * day, 0.66 + 0.3 * day, 0.8 + 0.2 * day);
    sky.groundColor.setRGB(0.6, 0.57, 0.55).multiplyScalar(0.6 + 0.4 * day);
  };
  fill(smoothstep(-4, 18, 0), 0);
  scene.add(sky);
  const mid = flat.getCenter(new THREE.Vector3()), reach = Math.hypot(flat.max.x - flat.min.x, flat.max.z - flat.min.z) / 2 + 0.5;
  if (exterior) {
    scene.add(sunLight, sunLight.target);
    sunLight.target.position.copy(mid);
  }
  if (sunOn) { // drawn again only when the sun or the exterior moves
    Object.assign(r.shadowMap, {enabled: true, type: THREE.PCFSoftShadowMap, autoUpdate: false});
    sunLight.castShadow = true;
    sunLight.shadow.mapSize.setScalar(low ? 1024 : 2048);
    Object.assign(sunLight.shadow.camera, {left: -reach, right: reach, top: reach, bottom: -reach, near: 1, far: 400}).updateProjectionMatrix();
    sunLight.shadow.camera.layers.enable(1);
    Object.assign(sunLight.shadow, {bias: -0.0004, normalBias: 0.02});
  }
  const H = flat.max.y - flat.min.y, casters = new THREE.Group();
  scene.add(casters, nbs);
  // the units next to the flat in its building (exterior.neighbours: [x, y, w, d] cm, plan axes): closed clay volumes at the flat's level, so the
  // building reads as continuous; seen as high as the cut walls (they follow the section), full height for the sun
  const clayMat = new THREE.MeshStandardMaterial({color: '#e9e5df', roughness: 1}), unit = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  for (const [x, y, w, d] of exterior?.neighbours ?? []) {
    const n = new THREE.Mesh(unit, clayMat);
    n.scale.set(w / 100, H, d / 100); n.position.copy(toThree([x + w / 2, y + d / 2, flat.min.y * 100]));
    const c = n.clone(); c.layers.set(1); c.castShadow = true;
    nbs.add(n); casters.add(c);
  }
  // the building under the flat until the exterior glb (its real building) replaces it: the flat's footprint down to the street (`floor` m),
  // or a 40 cm slab without one, fading into the horizon colour towards the bottom
  const below = exterior?.floor > 0 ? exterior.floor : 0.4;
  const plinth = new THREE.Mesh(new THREE.BoxGeometry(flat.max.x - flat.min.x, below, flat.max.z - flat.min.z),
    new THREE.MeshStandardMaterial({color: '#e9e5df', roughness: 1}));
  plinth.position.set((flat.min.x + flat.max.x) / 2, flat.min.y - below / 2 - 0.002, (flat.min.z + flat.max.z) / 2);
  plinth.material.onBeforeCompile = s => {
    worldPos(s);
    s.fragmentShader = s.fragmentShader.replace('#include <fog_fragment>',
      `#include <fog_fragment>\ngl_FragColor.rgb = mix(fogColor, gl_FragColor.rgb, smoothstep(${(flat.min.y - below).toFixed(3)}, ${(flat.min.y - Math.min(below, 3) * 0.3).toFixed(3)}, vW.y));`);
  };
  scene.add(plinth);
  const updateSun = () => {
    if (!sunOn) return;
    const p = sunPosition(clock ?? new Date(), exterior.lat, exterior.lon), el = p.elevation, day = smoothstep(-4, 18, el), warm = smoothstep(2, 30, el);
    Object.assign(sun, {elevation: el, azimuth: p.azimuth});
    skyK = skyLevel(el); md = mood(el);
    lightOf('daylight').rgb.setRGB(1, 0.9 + 0.1 * warm, 0.78 + 0.22 * warm); // the sky light, warmer with a low sun: morning and late afternoon
    fill(day, md.night);
    sunLight.position.copy(mid).addScaledVector(new THREE.Vector3(...p.dir).applyAxisAngle(UP, rot), 150);
    sunLight.intensity = 6 * EXPO * smoothstep(0, 12, el);
    sunLight.color.setRGB(1, 0.6 + 0.36 * warm, 0.35 + 0.57 * warm);
    SUN_UNI.uSun.value = SUN_IN;
    r.shadowMap.needsUpdate = true;
    apply();
  };
  let extLoaded = false, ext = null;
  // the flat stands on its own building as on a plinth: every building within CLEAR m of the flat is lowered, whole, to the flat's floor (its
  // own building, and the neighbours that would hide it). Whole closed volumes: no section to paint, nothing left floating at any angle. Their
  // shadow casters keep the real heights, but for the flat's own building.
  const CLEAR = 20, blocks = [];
  const pieces = geo => { // the vertex lists of the connected pieces of a mesh (one per building): joined by triangles and by position
    const p = geo.attributes.position, n = p.count, up = Int32Array.from({length: n}, (_, i) => i), seen = new Map(), out = new Map();
    const find = i => {while (up[i] !== i) i = up[i] = up[up[i]]; return i;};
    const join = (a, b) => {up[find(a)] = find(b);};
    for (let i = 0; i < n; i++) {
      const k = `${p.getX(i).toFixed(2)} ${p.getY(i).toFixed(2)} ${p.getZ(i).toFixed(2)}`;
      seen.has(k) ? join(i, seen.get(k)) : seen.set(k, i);
    }
    const ix = geo.index?.array, at = t => ix ? ix[t] : t;
    for (let t = 0; t < (ix ? ix.length : n); t += 3) {join(at(t), at(t + 1)); join(at(t), at(t + 2));}
    for (let i = 0; i < n; i++) {const r = find(i); out.has(r) ? out.get(r).push(i) : out.set(r, [i]);}
    return [...out.values()];
  };
  const lower = (mesh, orig, parts, near) => { // every piece within `near` m of the flat comes down, whole, to the flat's floor
    const pos = mesh.geometry.attributes.position, M = mesh.matrixWorld, inv = M.clone().invert(), lo = flat.min.y - 0.05, v = new THREE.Vector3();
    pos.array.set(orig);
    for (const idx of parts) {
      const b = new THREE.Box3();
      for (const i of idx) b.expandByPoint(v.fromBufferAttribute(pos, i).applyMatrix4(M));
      const dx = Math.max(flat.min.x - b.max.x, b.min.x - flat.max.x, 0), dz = Math.max(flat.min.z - b.max.z, b.min.z - flat.max.z, 0);
      if (Math.hypot(dx, dz) > near || b.max.y <= lo) continue;
      for (const i of idx) {v.fromBufferAttribute(pos, i).applyMatrix4(M); v.y = Math.min(v.y, lo); v.applyMatrix4(inv); pos.setXYZ(i, v.x, v.y, v.z);}
    }
    pos.needsUpdate = true;
    mesh.geometry.computeBoundingBox(); mesh.geometry.computeBoundingSphere();
  };
  const settle = () => { // (again after placeAt moved the exterior)
    ext.updateMatrixWorld(true);
    for (const {mesh, caster, orig, parts} of blocks) {lower(mesh, orig, parts, CLEAR); lower(caster, orig, parts, 0.3);}
    r.shadowMap.needsUpdate = true;
  };
  const loadExterior = async () => {
    if (!exterior?.glb) return false;
    try {
      const g = await new GLTFLoader().loadAsync(exterior.glb);
      // quiet context: the surroundings melt into the horizon colour a few metres past the flat
      const fade = Math.hypot(flat.max.x - flat.min.x, flat.max.z - flat.min.z) / 2;
      const melt = s => {
        worldPos(s);
        s.fragmentShader = s.fragmentShader.replace('#include <fog_fragment>', `#include <fog_fragment>
gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor, smoothstep(${(fade + 4).toFixed(1)}, ${(fade + 28).toFixed(1)}, length(vW.xz - vec2(${mid.x.toFixed(2)}, ${mid.z.toFixed(2)}))));`);
      };
      // metalness 0: a glb mesh without a material is metallic by the glTF default, black without an env map. The trees are not drawn (a quiet
      // massing) but cast their shadow
      const add = [];
      g.scene.traverse(o => {
        if (!o.isMesh) return;
        if (o.material.name === 'tree') {o.layers.set(1); o.castShadow = true; return;}
        Object.assign(o.material, {metalness: 0, onBeforeCompile: melt});
        if (o.material.name !== 'clay') return;
        const caster = Object.assign(o.clone(), {geometry: o.geometry.clone(), castShadow: true});
        caster.layers.set(1); add.push([o.parent, caster]);
        blocks.push({mesh: o, caster, orig: o.geometry.attributes.position.array.slice(), parts: pieces(o.geometry)});
      });
      for (const [parent, c] of add) parent.add(c);
      g.scene.position.copy(origin); g.scene.rotation.y = rot;
      ext = g.scene;
      scene.remove(plinth);
      scene.add(g.scene);
      settle();
      extLoaded = true;
      updateSun();
      return true;
    } catch (e) {console.warn('Madori: the exterior did not load, showing the flat alone.', e); return false;}
  };

  resize();
  updateSun();
  apply();
  // a silent black frame must be impossible: read a grid of pixels back right after the draw (before the compositor clears them)
  const black = () => {
    const gl = r.getContext(), w = gl.drawingBufferWidth, h = gl.drawingBufferHeight, px = new Uint8Array(4);
    let sum = 0;
    for (let i = 1; i < 8; i++) for (let j = 1; j < 8; j++) {gl.readPixels(w * i >> 3, h * j >> 3, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); sum += px[0] + px[1] + px[2];}
    return sum < 40;
  };
  if (black() && post) {post = false; draw();} // retry without the post-processing chain
  if (black()) throw new Error(`The first frame is black (post-processing ${post ? 'on' : 'off'}, ${r.getContext().getParameter(r.getContext().VERSION)}). The scene loaded but nothing is lit.`);

  const exteriorReady = loadExterior(); // after the first frame: the room shows while the surroundings stream in
  const sunTimer = sunOn && !clock ? setInterval(updateSun, 300000) : 0;

  // a hotspot hides behind a wall: one ray from the camera to the lamp (stopping 25 cm short, the fixture is around it), cached until the camera moves
  const ray = new THREE.Raycaster(), seen = new WeakMap();
  const cutAway = h => cuts.has(h.object.material.name) && isCut(h.point.toArray(), {dir: cutU.uCutDir.value.toArray(), box: cutU.uCutBox.value.toArray(), y: cutU.uCutY.value});
  const occluded = (pos, t) => {
    let c = seen.get(pos);
    if (c?.v === camVer) return c.o;
    const d = t.clone().sub(cam.position), dist = d.length();
    ray.set(cam.position, d.divideScalar(dist)); ray.far = Math.max(0, dist - 0.25);
    seen.set(pos, c = {v: camVer, o: ray.intersectObjects(solids, false).some(h => !cutAway(h))});
    return c.o;
  };

  // one flight at a time; a new one (or a skip) takes over from wherever the camera is
  let raf = 0, flying = false, endFlight = () => {};
  const go = (sample, ms) => new Promise(ok => {
    endFlight();
    const s = performance.now();
    const step = now => {
      const k = ms > 0 ? Math.min(1, (now - s) / ms) : 1;
      sample(ease(k)); ctl.update(); moved();
      if (k < 1) raf = requestAnimationFrame(step); else endFlight();
    };
    endFlight = () => {cancelAnimationFrame(raf); endFlight = () => {}; ok();};
    step(s);
  });
  // the camera swings around its target (turning by angle, distance and height, the short way round), so a quarter turn between two stops
  // stays above the flat instead of cutting across it
  const flyTo = ({position, target}, ms = 800) => {
    const t0 = ctl.target.clone(), t1 = toThree(target), s0 = new THREE.Spherical().setFromVector3(cam.position.clone().sub(t0));
    const s1 = new THREE.Spherical().setFromVector3(toThree(position).sub(t1)), sp = new THREE.Spherical();
    const turn = s1.theta - s0.theta - Math.round((s1.theta - s0.theta) / (2 * Math.PI)) * 2 * Math.PI;
    return go(e => {
      ctl.target.lerpVectors(t0, t1, e);
      cam.position.setFromSpherical(sp.set(s0.radius + (s1.radius - s0.radius) * e, s0.phi + (s1.phi - s0.phi) * e, s0.theta + turn * e)).add(ctl.target);
    }, ms);
  };
  const street = exterior && (exterior.street ?? {position: [...(exterior.offset ?? [0, 0]), -(exterior.floor ?? 0) * 100 + 170], target: views.Overview.target});
  const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const intro = async () => { // from the street up to the overview
    if (!street) return;
    if (reduced() || !extLoaded) {set(views.Overview); return;}
    const skip = () => {if (flying) {flying = false; off(); flyTo(views.Overview, 450);}}; // any input: land on the overview
    const off = () => {for (const t of ['pointerdown', 'keydown', 'wheel']) removeEventListener(t, skip, true);};
    for (const t of ['pointerdown', 'keydown', 'wheel']) addEventListener(t, skip, true);
    flying = true; set(street);
    await flyTo(views.Overview, 5000);
    off(); flying = false;
  };

  const room = name => rooms.find(rm => rm.name === name);
  // the owner's zoom (pinch, wheel, buttons): every framing comes this much closer to its target, so it holds across turns and rooms
  let zoom = 1;
  return {
    lamps, views, rooms, sunOn,
    lights: rows,
    focus(name, {insets, ms = 800} = {}) {
      const r = Array.isArray(name) ? name : room(name) && boxOf(rectsOf(name)), v = fit(r ? [r[0] - 30, r[1] - 30, r[2] + 60, r[3] + 60] : flatRect, insets); // a room with a little of what is around it
      return flyTo(zoomed(v, zoom), ms);
    },
    get zoom() {return zoom;},
    set zoom(z) {zoom = Math.min(ZOOM[1], Math.max(ZOOM[0], z));}, // focus again to see it
    highlight(name, {hover = false} = {}) {(hover ? tintHover : tintSel)(room(name) ? rectsOf(name) : []);}, // a room's floors, with its zones
    get stop() {return stop;},
    turn(d) { // to the next viewpoint stop (d = 1 or -1); the caller frames again (focus) to fly there
      stop = (stop + d + 4) % 4;
      const a = stop * Math.PI / 2;
      look = [look0[0] * Math.cos(a) - look0[1] * Math.sin(a), look0[0] * Math.sin(a) + look0[1] * Math.cos(a)];
      frameAll();
      return stop;
    },
    addArea({at, range = 300, look, fov = 360, rgb = [1, 1, 1]}) {
      const a = look ? Math.atan2(look[1] - at[1], look[0] - at[0]) : 0, f = Math.min(fov, 360) * Math.PI / 180;
      const mat = new THREE.MeshBasicMaterial({map: glow, color: new THREE.Color(...rgb), transparent: true, opacity: 0.35, depthWrite: false, fog: false,
        polygonOffset: true, polygonOffsetFactor: -2});
      const mesh = new THREE.Mesh(new THREE.CircleGeometry(range / 100, 48, a - f / 2, f).rotateX(-Math.PI / 2), mat);
      mesh.position.copy(toThree([at[0], at[1], flat.min.y * 100 + 1.5]));
      mesh.userData.treatAsOpaque = true; // as the floor tint
      areas.add(mesh); draw();
      return {set(active) {mat.opacity = active ? 0.8 : 0.35; draw();}};
    },
    addPiece({at: [x, y, z = 0], size: [w, d, h], color = '#8555e7', model, draco = './draco/'}) { // the room a piece of furniture would take: a see-through volume with its edges, standing at `at` (cm, centre)
      const box = new THREE.BoxGeometry(w / 100, h / 100, d / 100), lines = new THREE.EdgesGeometry(box);
      const face = new THREE.MeshBasicMaterial({color, transparent: true, opacity: 0.4, depthWrite: false, fog: false});
      const edge = new THREE.LineBasicMaterial({color: '#ffffff', fog: false});
      const group = new THREE.Group().add(new THREE.Mesh(box, face), new THREE.LineSegments(lines, edge));
      for (const n of group.children) n.userData.treatAsOpaque = true; // as the floor tint
      group.position.copy(toThree([x, y, flat.min.y * 100 + z + h / 2 + 0.5]));
      scene.add(group); draw();
      // model: a glb of the piece itself (Draco and WebP welcome) replaces the volume once loaded, standing in it; the volume stays if it fails
      let pivot = null, turn = 0, gone = false, fit = () => {};
      const loaded = !model ? Promise.resolve(false) : new GLTFLoader().setMeshoptDecoder(MeshoptDecoder)
        .setDRACOLoader(dracoLoader ??= new DRACOLoader().setDecoderPath(draco)).loadAsync(model).then(g => {
          if (gone) return false;
          const inner = g.scene, b = new THREE.Box3().setFromObject(inner), c = b.getCenter(new THREE.Vector3()), s = b.getSize(new THREE.Vector3());
          inner.position.set(-c.x, -b.min.y, -c.z); // its footprint's centre on the floor
          inner.traverse(o => { if (o.material) Object.assign(o.material, {envMap: env, envMapIntensity: m.env.gain * EXPO, fog: false}); });
          pivot = new THREE.Group().add(inner);
          pivot.position.copy(toThree([x, y, flat.min.y * 100 + z]));
          fit = () => { const f = fitPiece([s.x, s.z], [w, d], turn); pivot.rotation.y = f.angle; pivot.scale.setScalar(f.scale); draw(); };
          scene.remove(group); scene.add(pivot); fit();
          return true;
        }, e => { console.warn('piece model', e); return false; });
      return {
        loaded, // Promise<boolean>: the model stands in the flat
        turn() { turn++; fit(); }, // a quarter turn: which way a model faces is not known
        dispose() {
          gone = true; scene.remove(group, ...(pivot ? [pivot] : []));
          for (const o of [box, lines, face, edge]) o.dispose();
          pivot?.traverse(o => { o.geometry?.dispose(); for (const v of Object.values(o.material ?? {})) v?.isTexture && v !== env && v.dispose(); o.material?.dispose(); });
          draw();
        },
      };
    },
    addFan({at, height = 90, face = 0}) { // a bladeless fan on the floor, drawn here (not baked): base, filter, loop; face = degrees from -y towards +x
      const h = height / 100, base = h * 0.36, loop = h - base;
      const lit = {envMap: env, envMapIntensity: m.env.gain * EXPO, fog: false}; // the flat's probe gives the metal its reflections
      const body = new THREE.MeshStandardMaterial({color: '#dde0e6', roughness: 0.3, metalness: 0.45, emissive: '#2e3138', ...lit});
      const holes = document.createElement('canvas'); holes.width = holes.height = 16; // the perforated filter: one hole per tile
      const hx = holes.getContext('2d'); hx.fillStyle = '#fff'; hx.fillRect(0, 0, 16, 16); hx.fillStyle = '#555'; hx.beginPath(); hx.arc(8, 8, 4.5, 0, 7); hx.fill();
      const mesh = Object.assign(new THREE.CanvasTexture(holes), {wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, colorSpace: THREE.SRGBColorSpace, anisotropy: 4});
      mesh.repeat.set(36, 14);
      const dark = new THREE.MeshStandardMaterial({color: '#858c99', map: mesh, roughness: 0.45, metalness: 0.35, emissive: '#1c1e25', ...lit});
      const glowing = new THREE.MeshBasicMaterial({color: '#4f8dff', fog: false});
      const group = new THREE.Group(), head = new THREE.Group(), parts = [];
      const add = (parent, geo, mat, y) => { const n = new THREE.Mesh(geo, mat); n.position.y = y; n.userData.treatAsOpaque = true; parent.add(n); parts.push(geo); return n; };
      add(group, new THREE.CylinderGeometry(0.1, 0.11, base * 0.7, 32), dark, base * 0.35); // filter
      add(group, new THREE.CylinderGeometry(0.095, 0.1, base * 0.3, 32), body, base * 0.85);
      const light = add(group, new THREE.TorusGeometry(0.097, 0.006, 8, 40).rotateX(Math.PI / 2), glowing, base * 0.72);
      const oval = new THREE.CatmullRomCurve3(Array.from({length: 24}, (_, i) => { const a = i / 24 * Math.PI * 2; return new THREE.Vector3(Math.cos(a) * 0.095, Math.sin(a) * loop * 0.47, 0); }), true);
      add(head, new THREE.TubeGeometry(oval, 72, 0.022, 24, true).scale(1, 1, 2.2), body, loop * 0.5); // the loop is a band: deeper than it is thick
      const ring = new THREE.TubeGeometry(oval, 72, 0.005, 6, true), air = [0, 1, 2].map(() => {
        const n = add(head, ring, new THREE.MeshBasicMaterial({color: '#9fc4ff', transparent: true, opacity: 0, depthWrite: false, fog: false}), loop * 0.5);
        n.visible = false; return n;
      });
      head.position.y = base; group.add(head);
      group.position.copy(toThree([at[0], at[1], flat.min.y * 100]));
      group.rotation.y = THREE.MathUtils.degToRad(face);
      scene.add(group);
      let raf = 0, state = {}, start = 0;
      const still = () => { cancelAnimationFrame(raf); raf = 0; head.rotation.y = 0; for (const n of air) n.visible = false; };
      const step = now => {
        raf = requestAnimationFrame(step);
        if (now - (step.last ?? 0) < 40) return; // ~25 frames a second is enough for a fan
        step.last = now;
        const s = (now - start) / 1000, speed = 0.35 + (state.speed ?? 0) / 100;
        head.rotation.y = state.oscillating ? Math.sin(s * 0.9) * 0.6 : 0;
        air.forEach((n, i) => { const k = (s * speed + i / 3) % 1; n.visible = true; n.position.z = k * 0.55; n.scale.set(1 + k * 0.5, 1 + k * 0.15, 1); n.material.opacity = 0.55 * (1 - k); });
        draw();
      };
      draw();
      return {
        set(next, {animate = false} = {}) {
          state = next ?? {};
          light.visible = !!state.on;
          if (animate && state.on) { if (!raf) { start = performance.now(); raf = requestAnimationFrame(step); } } else if (raf) still();
          draw();
        },
        dispose() { still(); scene.remove(group); for (const g of parts) g.dispose(); body.dispose(); dark.dispose(); mesh.dispose(); glowing.dispose(); for (const n of air) n.material.dispose(); },
      };
    },
    placeAt(x, y) { // the exterior moves so the point under the pixel comes under the flat's centre (same floor and rotation)
      if (!ext) return null;
      ray.setFromCamera(new THREE.Vector2(x / canvas.clientWidth * 2 - 1, 1 - y / canvas.clientHeight * 2), cam); ray.far = Infinity;
      const hit = ray.intersectObject(ext, true)[0];
      if (!hit) return null;
      const c = flat.getCenter(new THREE.Vector3());
      ext.position.x += c.x - hit.point.x; ext.position.z += c.z - hit.point.z;
      origin.copy(ext.position); settle(); updateSun();
      const o = fromThree(ext.position);
      return [Math.round(o[0] * 10) / 10, Math.round(o[1] * 10) / 10];
    },
    get clay() {return uni.uClay.value > 0;}, // a light check: every surface the same grey, so a picture shows the light alone
    set clay(v) {uni.uClay.value = v ? 1 : 0; draw();},
    get post() {return post;},
    setPost(on) {post = on; draw();},
    setLight(id, {on, intensity, rgb} = {}) {
      const w = lightOf(id);
      if (!w) return;
      if (on !== undefined) w.on = on;
      if (intensity !== undefined) w.level = intensity;
      if (rgb !== undefined) Array.isArray(rgb) ? w.rgb.setRGB(...rgb) : w.rgb.set(rgb);
      apply();
    },
    roomAt(x, y) { // the view name of the room under a canvas pixel, 'Overview' off the rooms
      ray.setFromCamera(new THREE.Vector2(x / canvas.clientWidth * 2 - 1, 1 - y / canvas.clientHeight * 2), cam); ray.far = Infinity;
      const hit = ray.intersectObjects(solids, false).find(h => !cutAway(h)), p = hit && fromThree(hit.point);
      return (p && (m.rooms ?? []).find(({rect: [x0, y0, w, d]}) => p[0] >= x0 && p[0] <= x0 + w && p[1] >= y0 && p[1] <= y0 + d))?.name ?? 'Overview';
    },
    pick(x, y) { // visible lamps only
      let best = null, d = 32; // px
      for (const l of lamps) {
        const p = this.project(l.position);
        const e = Math.hypot(p.x - x, p.y - y);
        if (p.visible && e < d) best = l.id, d = e;
      }
      return best;
    },
    project(pos) {
      const t = toThree(pos), p = t.clone().project(cam), w = canvas.clientWidth, h = canvas.clientHeight;
      const x = (p.x + 1) / 2 * w, y = (1 - p.y) / 2 * h;
      const inside = p.z > -1 && p.z < 1 && x >= 0 && x <= w && y >= 0 && y <= h;
      return {x, y, inside, visible: inside && !occluded(pos, t)};
    },
    flyTo,
    intro,
    get flying() {return flying;},
    get camera() {return {position: fromThree(cam.position), target: fromThree(ctl.target)};},
    exteriorReady,
    sun,
    setTime(date) {clock = date ? new Date(date) : null; updateSun();},
    get quality() {return {post, dpr};},
    get adaptive() {return adaptive;},
    set adaptive(v) {adaptive = v;},
    get fps() {return gov.fps;},
    onQuality(cb) {qlisteners.add(cb); return () => qlisteners.delete(cb);},
    // draw continuously for `ms` while turning around the target: the frame rate of the real scene on this device
    bench(ms = 3000) {
      return new Promise(ok => {
        const p = cam.position.clone(), t = ctl.target.clone(), s = performance.now();
        let n = 0;
        const step = now => {
          cam.position.sub(ctl.target).applyAxisAngle(UP, 0.004).add(ctl.target); ctl.update(); moved(); n++;
          if (now - s < ms) requestAnimationFrame(step);
          else {cam.position.copy(p); ctl.target.copy(t); ctl.update(); ok({fps: +(n * 1000 / (now - s)).toFixed(1), frames: n, ...this.quality});}
        };
        requestAnimationFrame(step);
      });
    },
    onRender(cb) {listeners.add(cb); return () => listeners.delete(cb);},
    onContextLost(cb) {onLost = cb;},
    dispose() {
      endFlight(); clearInterval(sunTimer);
      removeEventListener('resize', resize);
      canvas.removeEventListener('webglcontextlost', lost);
      composer.dispose(); pmrem.dispose(); glow.dispose(); skyTex.dispose(); plinth.geometry.dispose(); plinth.material.dispose(); r.dispose();
      listeners.clear(); qlisteners.clear();
    },
  };
}
