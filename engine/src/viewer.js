// Baked light (ADR 0002) on flat matte materials: diffuse = albedo * sum(map_i * rgb_i * level_i), specular from a baked probe.
// Style A: a dollhouse seen from above, the near walls cut down per pixel, a time-of-day sky; style C (dark) after sunset.
// Render on demand only. Coordinates in this API are the yaml's: cm, x right, y forward, z up.
import * as THREE from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {MeshoptDecoder} from 'three/addons/libs/meshopt_decoder.module.js';
import {EffectComposer, RenderPass, EffectPass, VignetteEffect, SMAAEffect, ToneMappingEffect, ToneMappingMode, BrightnessContrastEffect, HueSaturationEffect} from 'postprocessing';
import {N8AOPostPass} from 'n8ao';
import {sunPosition} from '../../exterior/sun.js';
import {smoothstep, frame, isCut, cutHeight, mood, governor, stepDown} from './util.js';

const GRADE = new THREE.Color(1, 0.99, 0.955); // a touch warm, applied to every light (ADR 7)
const EXPO = 0.7; // three's AgX runs brighter than Blender's at equal exposure
const LAMP_TINT = 0.55; // share of a lamp's colour kept (the rest is white): 2700 K reads warm without turning the matte palette orange
// yaml (x, y, z) cm <-> three (x, z, -y) m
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
// interior materials are lit by the baked maps only: the sun and the sky fill belong to the exterior
const noExteriorLights = s => {
  s.fragmentShader = s.fragmentShader.replace('#include <lights_fragment_begin>', THREE.ShaderChunk.lights_fragment_begin
    .replace('#if ( NUM_DIR_LIGHTS > 0 ) && defined( RE_Direct )', '#if 0').replace('#if ( NUM_HEMI_LIGHTS > 0 )', '#if 0'));
};
const ease = t => t < .5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
// sky gradients (sRGB: horizon, zenith) and the section cap (linear) of the three moods; dusk is style A, night style C
const SKY = {dusk: ['#bfaaa2', '#262c44'], day: ['#f4f2ee', '#bfd3e8'], night: ['#121624', '#020306']};
const CAP = {dusk: [0.07, 0.066, 0.064], day: [0.12, 0.115, 0.11], night: [0.02, 0.02, 0.022]}; // a soft warm poche, as an architect's section
const NOON = 320; // the baked daylight level is a dusk; full sun is this many times brighter (with the lamps off, a December noon reads as a bright room)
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
// cheap procedural detail on the real colours (ADR 7), in world space (m). uPat: 0 none, 1 planks, 2 grain, 3 tiles, 4 weave, 5 ribs.
// Lines are antialiased and fade out before they get thinner than a pixel, so the overview does not shimmer.
const PATTERNS = {planks: 1, grain: 2, tiles: 3, weave: 4, ribs: 5};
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
 *   setLight(id, {on, intensity, rgb}), setPost(on), pick(x, y) -> lampId|null, roomAt(x, y) -> view name, project(pos) -> {x, y, visible}
 *   (visible: in frame and not behind a wall), flyTo({position, target}, ms), onRender(cb), dispose().  x, y are canvas pixels.
 *   rooms [{name, rect}], focus(room|null, {insets: {top, right, bottom, left} px kept clear, ms}) -> Promise (frames the room, or the whole
 *   flat, in the rest of the screen), highlight(room|null) (a soft tint on its floor), addArea({at: [x, y] cm, range: cm, look?: [x, y],
 *   fov?: deg, rgb}) -> {set(active)} (a soft sector on the floor: a camera's field of view, a motion sensor's range), sunOn,
 *   placeAt(x, y) -> offset [x, y] cm|null (moves the exterior so the flat sits where the pixel hits it: picking one's flat on the block).
 *   camera {position, target} (cm). No gesture moves the camera: only focus, flyTo and intro do (ADR 8).
 *   exterior (optional) {glb?, offset: [x, y] cm (where the exterior's origin sits in the flat), floor: m above the street, rotation: deg
 *     clockwise from north of the flat's +y, lat, lon, time?: ISO string (fixed sun), street?: view}. lat/lon alone (no glb) drive the sky and night style.
 *   exteriorReady: Promise<boolean> (the exterior loads after the first frame; false = none or failed), intro() -> Promise (street -> overview,
 *   any input skips it, reduced motion jumps), flying, setTime(date|null), sun {elevation, azimuth},
 *   quality {post, dpr} + onQuality(cb) (steps down by itself when fps < 30 for 2 s; adaptive = false stops that), fps, bench(ms) -> {fps, frames}.
 * Rejects with a readable Error when the glb is not what the bake makes or the first frame is black.
 */
export async function createViewer({canvas, glbUrl, exterior, quality = {}, onProgress}) {
  // low (phones, <= 4 GB): no post-processing, pixel ratio <= 1.5, half-size light maps; auto unless asked
  const low = quality.low ?? (matchMedia('(pointer:coarse)').matches || (navigator.deviceMemory || 8) <= 4);
  let post = quality.post ?? !low;
  const r = new THREE.WebGLRenderer({canvas, antialias: true, powerPreference: 'high-performance'});
  r.toneMapping = THREE.AgXToneMapping; // low quality; the post path tone-maps in the composer
  let dpr = quality.pixelRatio ?? Math.min(devicePixelRatio, low ? 1.5 : 2);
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
  const draw = () => {
    if (flat) { // the section follows the camera
      const d = ctl.target.clone().sub(cam.position);
      cutU.uCutDir.value.set(d.x, d.z).normalize();
      cutU.uCutY.value = cutHeight(cam.position.y, flat.min.y, flat.max.y);
    }
    // the composer turned the renderer's autoClear off: without this clear, a second draw in the same frame (a camera move, a resize) kept
    // the first one's depth, and most of the flat failed the depth test and vanished (the owner's recording, the old visual refs)
    if (post) composer.render(); else {r.clear(); r.render(scene, cam);}
    listeners.forEach(f => f());
    if (adaptive) gov.tick(performance.now());
  };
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
  for (const [what, t] of [['base', m.base], ['daylight', m.daylight], ['env', m.env], ...Object.entries(m.lamps).map(([id, l]) => ['lamp ' + id, l])]) {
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
  const tex = async i => {
    const t = await gltf.parser.getDependency('texture', i);
    return Object.assign(low ? half(t) : t, {colorSpace: THREE.SRGBColorSpace, generateMipmaps: false, minFilter: THREE.LinearFilter});
  };
  // rows: base (ambient), daylight, then one per lamp; k = uniform suffix
  const rows = [{k: 'B', id: 'ambient', ...m.base}, {k: 'D', id: 'daylight', ...m.daylight}, ...Object.entries(m.lamps).map(([id, l], i) => ({k: i, id, ...l}))];
  const lightOf = id => rows.find(w => w.id === id);
  const uni = {uAlbedo: {value: 1}};
  for (const w of rows) {
    uni['t' + w.k] = {value: await tex(w.texture)};
    uni['c' + w.k] = {value: new THREE.Vector3()};
    w.on = true; w.level = w.level ?? 1;
    w.lamp = !!w.rgb;
    w.rgb = w.rgb ? new THREE.Color().setRGB(...w.rgb) : new THREE.Color(1, 1, 1);
  }
  // MeshStandardMaterial keeps normal map, roughness and the probe; the baked sum replaces its lightmap lookup
  const mix = rows.map(w => `c${w.k}*texture2D(t${w.k},uv).rgb`).join('+');
  const decl = rows.map(w => `uniform sampler2D t${w.k};uniform vec3 c${w.k};`).join('') + `uniform float uAlbedo;vec3 mixLM(vec2 uv){return ${mix};}\n`;
  THREE.ShaderChunk.lights_fragment_maps = THREE.ShaderChunk.lights_fragment_maps
    .replace('texture2D( lightMap, vLightMapUv )', 'vec4( mixLM( vLightMapUv ), 1. )')
    .replace('iblIrradiance += getIBLIrradiance( geometryNormal );', ''); // the probe is for reflections only
  // uAlbedo darkens the matte colours at night (style C): the lamps become the main light
  // uPat: this material's pattern (a uniform per material: one program for all)
  const patch = (s, uPat) => {
    Object.assign(s.uniforms, uni, {uPat});
    worldPos(s);
    s.fragmentShader = decl + DETAIL + s.fragmentShader.replace('#include <color_fragment>',
      '#include <color_fragment>\ndiffuseColor.rgb *= uAlbedo;\nif (uPat > .5) diffuseColor.rgb *= detail(vW);');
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
    if (s.name === 'plaster' || s.name === 'shell') walls.expandByObject(o);
    const cut = cuts.has(s.name);
    if (cut) Object.assign(s, {side: THREE.DoubleSide, alphaToCoverage: true});
    if (s.name === 'shell') {
      s.envMap = null;
      s.onBeforeCompile = cutPatch;
      s.customProgramCacheKey = () => 'madori-shell';
      return;
    }
    s.lightMap = uni.tB.value; s.lightMap.channel = 0;
    const uPat = {value: PATTERNS[m.patterns?.[s.name]] ?? 0};
    s.onBeforeCompile = cut ? st => {patch(st, uPat); cutPatch(st);} : st => patch(st, uPat);
    s.customProgramCacheKey = () => cut ? 'madori-cut' : 'madori';
  });
  scene.add(halo);
  flat = walls.isEmpty() ? new THREE.Box3().setFromObject(gltf.scene) : walls; // the walls: a prop may stick out (the cut and the plinth follow the walls)
  cutU.uTop.value = flat.max.y - 0.005;
  cutU.uCutBox.value.set(flat.min.x + 0.2, flat.min.z + 0.2, flat.max.x - 0.2, flat.max.z - 0.2);
  scene.add(gltf.scene);

  // dollhouse views: the overview looks along the yaml camera, from camera.elevation degrees up (default 55), then one view per room,
  // then the yaml's own views
  const look = [m.camera.look[0] - m.camera.at[0], m.camera.look[1] - m.camera.at[1]], el = m.camera.elevation ?? 55;
  // a room (or the flat) is framed by its floor and the first 1.2 m of its walls: what the cut leaves from above
  const rooms = (m.rooms ?? []).map(({name, rect}) => ({name, rect}));
  const flatRect = [flat.min.x * 100, -flat.max.z * 100, (flat.max.x - flat.min.x) * 100, (flat.max.z - flat.min.z) * 100];
  const fit = (rect, {top = 0, right = 0, bottom = 0, left = 0} = {}) => {
    const w = canvas.clientWidth || innerWidth, h = canvas.clientHeight || innerHeight, [x, y, rw, rd] = rect, z = flat.min.y * 100, pts = [];
    for (const px of [x, x + rw]) for (const py of [y, y + rd]) for (const pz of [z, z + 120]) pts.push([px, py, pz]);
    return frame(pts, look, {el, fov: cam.fov, aspect: w / h, region: [-1 + 2 * left / w, -1 + 2 * bottom / h, 1 - 2 * right / w, 1 - 2 * top / h]});
  };
  const views = {Overview: fit(flatRect), ...Object.fromEntries(rooms.map(rm => [rm.name, fit(rm.rect)])), ...m.views};
  const set = ({position, target}) => {cam.position.copy(toThree(position)); ctl.target.copy(toThree(target)); ctl.update();};
  set(views.Overview);
  // the selected room: a soft light tint on its floor
  const tintMat = new THREE.MeshBasicMaterial({color: '#fff', transparent: true, opacity: 0.16, depthWrite: false, fog: false, polygonOffset: true, polygonOffsetFactor: -4});
  const floorTint = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), tintMat);
  floorTint.visible = false; floorTint.renderOrder = 1;
  floorTint.userData.treatAsOpaque = true; // N8AO: a flat tint on the floor, not a transparent layer to blend (that path smears the frame)
  scene.add(floorTint);
  // device areas: a soft sector on the floor, brightest at the device (the halo texture, centred on the sector's apex)
  const areas = new THREE.Group();
  scene.add(areas);

  const sunOn = exterior?.lat != null && exterior?.lon != null; // the sun drives the daylight map, the sky and the night style; without it, dusk
  let md = mood(0), dayMul = 1;

  const apply = () => {
    const tint = (k, i) => new THREE.Color(k.dusk[i]).lerp(new THREE.Color(k.day[i]), md.day).lerp(new THREE.Color(k.night[i]), md.night);
    const hor = tint(SKY, 0), top = tint(SKY, 1), px = skyTex.image.data;
    [hor, hor.clone().lerp(top, 0.2), hor.clone().lerp(top, 0.55), top].forEach((c, i) => {const o = c.getRGB({}, THREE.SRGBColorSpace); px.set([o.r * 255, o.g * 255, o.b * 255, 255], i * 4);});
    skyTex.needsUpdate = true;
    scene.fog.color.copy(hor);
    cutU.uCap.value.setRGB(...CAP.dusk).lerp(new THREE.Color(...CAP.day), md.day).lerp(new THREE.Color(...CAP.night), md.night);
    uni.uAlbedo.value = 1 - 0.45 * md.night;
    for (const w of rows) {
      const on = (w.on ? w.level : 0) * (sunOn && w.id === 'daylight' ? dayMul * NOON : 1) * (w.id === 'ambient' ? (1 - 0.7 * md.night) * (sunOn ? 1 + 20 * dayMul : 1) : 1); // by day the sky fills the rooms without a window too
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
  // flat's floor, turned by `rotation`. Lit by one directional light and a sky fill, no cast shadows (a quiet massing: no shadow bands across the
  // roofs); the interior ignores both (the outside of the walls, 'shell', and the plinth take them).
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
  if (exterior) {
    scene.add(sunLight, sunLight.target);
    sunLight.target.position.copy(origin);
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
    dayMul = smoothstep(-4, 10, el); md = mood(el); // indoors the day comes up fast: a 5 degree morning sun already lights the rooms
    lightOf('daylight').rgb.setRGB(1, 0.72 + 0.28 * warm, 0.5 + 0.5 * warm); // a low sun comes in golden: morning and late afternoon
    fill(day, md.night);
    if (origin) {
      sunLight.position.copy(origin).addScaledVector(new THREE.Vector3(...p.dir).applyAxisAngle(UP, rot), 250);
      sunLight.intensity = 6 * EXPO * smoothstep(0, 12, el);
      sunLight.color.setRGB(1, 0.6 + 0.36 * warm, 0.35 + 0.57 * warm);
    }
    apply();
  };
  let extLoaded = false, ext = null;
  // the flat stands on its own building as on a plinth: every building within CLEAR m of the flat is lowered, whole, to the flat's floor (its
  // own building, and the neighbours that would hide it). Whole closed volumes: no section to paint, nothing left floating at any angle.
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
  const settle = () => { // (again after placeAt moved the exterior)
    ext.updateMatrixWorld(true);
    const lo = flat.min.y - 0.05, v = new THREE.Vector3();
    for (const {mesh, orig, parts} of blocks) {
      const pos = mesh.geometry.attributes.position, M = mesh.matrixWorld, inv = M.clone().invert();
      pos.array.set(orig);
      for (const idx of parts) {
        const b = new THREE.Box3();
        for (const i of idx) b.expandByPoint(v.fromBufferAttribute(pos, i).applyMatrix4(M));
        const dx = Math.max(flat.min.x - b.max.x, b.min.x - flat.max.x, 0), dz = Math.max(flat.min.z - b.max.z, b.min.z - flat.max.z, 0);
        if (Math.hypot(dx, dz) > CLEAR || b.max.y <= lo) continue;
        for (const i of idx) {v.fromBufferAttribute(pos, i).applyMatrix4(M); v.y = Math.min(v.y, lo); v.applyMatrix4(inv); pos.setXYZ(i, v.x, v.y, v.z);}
      }
      pos.needsUpdate = true;
      mesh.geometry.computeBoundingBox(); mesh.geometry.computeBoundingSphere();
    }
  };
  const loadExterior = async () => {
    if (!exterior?.glb) return false;
    try {
      const g = await new GLTFLoader().loadAsync(exterior.glb);
      // quiet context: the surroundings melt into the horizon colour a few metres past the flat
      const mid = flat.getCenter(new THREE.Vector3()), fade = Math.hypot(flat.max.x - flat.min.x, flat.max.z - flat.min.z) / 2;
      const melt = s => {
        worldPos(s);
        s.fragmentShader = s.fragmentShader.replace('#include <fog_fragment>', `#include <fog_fragment>
gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor, smoothstep(${(fade + 4).toFixed(1)}, ${(fade + 28).toFixed(1)}, length(vW.xz - vec2(${mid.x.toFixed(2)}, ${mid.z.toFixed(2)}))));`);
      };
      // metalness 0: a glb mesh without a material is metallic by the glTF default, black without an env map. No trees: a quiet massing.
      g.scene.traverse(o => {
        if (!o.isMesh) return;
        if (o.material.name === 'tree') {o.visible = false; return;}
        Object.assign(o.material, {metalness: 0, onBeforeCompile: melt});
        if (o.material.name === 'clay') blocks.push({mesh: o, orig: o.geometry.attributes.position.array.slice(), parts: pieces(o.geometry)});
      });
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
      sample(ease(k)); ctl.update();
      if (k < 1) raf = requestAnimationFrame(step); else endFlight();
    };
    endFlight = () => {cancelAnimationFrame(raf); endFlight = () => {}; ok();};
    step(s);
  });
  const flyTo = ({position, target}, ms = 800) => {
    const p0 = cam.position.clone(), t0 = ctl.target.clone(), p1 = toThree(position), t1 = toThree(target);
    return go(e => {cam.position.lerpVectors(p0, p1, e); ctl.target.lerpVectors(t0, t1, e);}, ms);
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
  return {
    lamps, views, rooms, sunOn,
    lights: rows,
    focus(name, {insets, ms = 800} = {}) {
      const r = room(name)?.rect, v = fit(r ? [r[0] - 60, r[1] - 60, r[2] + 120, r[3] + 120] : flatRect, insets); // a room with a little of what is around it
      return flyTo(v, ms);
    },
    highlight(name) {
      const rm = room(name);
      floorTint.visible = !!rm;
      if (rm) {
        const [x, y, w, d] = rm.rect;
        floorTint.scale.set(w / 100, 1, d / 100);
        floorTint.position.copy(toThree([x + w / 2, y + d / 2, flat.min.y * 100 + 1]));
      }
      draw();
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
    placeAt(x, y) { // the exterior moves so the point under the pixel comes under the flat's centre (same floor and rotation)
      if (!ext) return null;
      ray.setFromCamera(new THREE.Vector2(x / canvas.clientWidth * 2 - 1, 1 - y / canvas.clientHeight * 2), cam); ray.far = Infinity;
      const hit = ray.intersectObject(ext, true)[0];
      if (!hit) return null;
      const c = flat.getCenter(new THREE.Vector3());
      ext.position.x += c.x - hit.point.x; ext.position.z += c.z - hit.point.z;
      origin.copy(ext.position); sunLight.target.position.copy(origin); settle(); updateSun();
      const o = fromThree(ext.position);
      return [Math.round(o[0] * 10) / 10, Math.round(o[1] * 10) / 10];
    },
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
      return {x, y, visible: p.z > -1 && p.z < 1 && x >= 0 && x <= w && y >= 0 && y <= h && !occluded(pos, t)};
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
          cam.position.sub(ctl.target).applyAxisAngle(UP, 0.004).add(ctl.target); ctl.update(); n++;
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
