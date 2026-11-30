// Baked light (ADR 0002) on PBR materials: diffuse = albedo * sum(map_i * rgb_i * level_i), specular from a baked probe.
// Render on demand only. Coordinates in this API are the yaml's: cm, x right, y forward, z up.
import * as THREE from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {KTX2Loader} from 'three/addons/loaders/KTX2Loader.js';
import {MeshoptDecoder} from 'three/addons/libs/meshopt_decoder.module.js';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {EffectComposer, RenderPass, EffectPass, BloomEffect, VignetteEffect, SMAAEffect, ToneMappingEffect, ToneMappingMode, BrightnessContrastEffect, HueSaturationEffect} from 'postprocessing';
import {N8AOPostPass} from 'n8ao';
import {sunPosition} from '../../exterior/sun.js';
import {smoothstep, introKeys, governor, stepDown} from './util.js';
// the basis transcoder travels inside the html: the loader fetches these two names, we hand it data/blob urls
import basisJs from 'three/addons/libs/basis/basis_transcoder.js?raw';
import basisWasm from 'three/addons/libs/basis/basis_transcoder.wasm?url';

const GRADE = new THREE.Color(1.04, 1, 0.93); // warm-neutral grade, applied to every light
const EXPO = 0.7; // three's AgX runs brighter than Blender's at equal exposure
// yaml (x, y, z) cm <-> three (x, z, -y) m
const toThree = p => new THREE.Vector3(p[0], p[2], -p[1]).divideScalar(100);
const fromThree = p => [p.x * 100, -p.z * 100, p.y * 100];
const UP = new THREE.Vector3(0, 1, 0);
const CONTRAST = 0.12, SATURATION = 0.08; // the grade: AgX alone is flat; both paths (post chain, plain renderer) apply the same
// plain-renderer path: contrast and saturation right after three's tone mapping (render targets are not tone mapped, so the post path is untouched)
THREE.ShaderChunk.tonemapping_fragment = `#if defined( TONE_MAPPING )
  gl_FragColor.rgb = max(toneMapping( gl_FragColor.rgb ), 0.);
  gl_FragColor.rgb = max((gl_FragColor.rgb - .5) * ${1 + CONTRAST} + .5, 0.);
  gl_FragColor.rgb = mix(vec3(dot(gl_FragColor.rgb, vec3(.2126, .7152, .0722))), gl_FragColor.rgb, ${1 + SATURATION});
#endif`;
// interior materials are lit by the baked maps only: the sun and the sky fill belong to the exterior
const noExteriorLights = s => {
  s.fragmentShader = s.fragmentShader.replace('#include <lights_fragment_begin>', THREE.ShaderChunk.lights_fragment_begin
    .replace('#if ( NUM_DIR_LIGHTS > 0 ) && defined( RE_Direct )', '#if 0').replace('#if ( NUM_HEMI_LIGHTS > 0 )', '#if 0'));
};
const ease = t => t < .5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;

/**
 * createViewer({canvas, glbUrl, exterior, quality: {low, post, pixelRatio, adaptive}, onProgress(0..1)}) -> Promise<viewer>
 * viewer: lamps [{id, entity, position}], lights [{id, lamp, on, intensity, rgb}], views {name: {position, target}},
 *   setLight(id, {on, intensity, rgb}), setPost(on), pick(x, y) -> lampId|null, project(pos) -> {x, y, visible} (visible: in frame and not behind a wall),
 *   flyTo({position, target}, ms), onRender(cb), dispose().  x, y are canvas pixels.
 *   exterior (optional) {glb, offset: [x, y] cm (where the exterior's origin sits in the flat), floor: m above the street, rotation: deg
 *     clockwise from north of the flat's +y, lat, lon, time?: ISO string (fixed sun), street?: view, window?: [x, y, z]}.
 *   exteriorReady: Promise<boolean> (the exterior loads after the first frame; false = none or failed), intro() -> Promise (street -> window -> room,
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
  scene.background = new THREE.Color();
  const cam = new THREE.PerspectiveCamera(57.5, 1, 0.05, 600);
  const ctl = new OrbitControls(cam, canvas); // no damping: damping needs a loop

  // post-processing: N8AO, bloom (only the HDR emissive fixtures pass the threshold), vignette, AgX, a touch of contrast and colour, then SMAA
  const composer = new EffectComposer(r, {frameBufferType: THREE.HalfFloatType});
  const ao = new N8AOPostPass(scene, cam, 1, 1);
  Object.assign(ao.configuration, {aoRadius: 0.35, distanceFalloff: 0.4, intensity: 2, gammaCorrection: false});
  composer.addPass(new RenderPass(scene, cam));
  composer.addPass(ao);
  composer.addPass(new EffectPass(cam, new BloomEffect({luminanceThreshold: 6, luminanceSmoothing: 0.1, intensity: 0.45, radius: 0.5, mipmapBlur: true}),
    new VignetteEffect({offset: 0.3, darkness: 0.5}), new ToneMappingEffect({mode: ToneMappingMode.AGX}),
    new BrightnessContrastEffect({contrast: CONTRAST}), new HueSaturationEffect({saturation: SATURATION})));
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
  const draw = () => {
    post ? composer.render() : r.render(scene, cam);
    listeners.forEach(f => f());
    if (adaptive) gov.tick(performance.now());
  };
  const resize = () => {
    const w = canvas.clientWidth || innerWidth, h = canvas.clientHeight || innerHeight;
    r.setSize(w, h, false); composer.setSize(w, h); cam.aspect = w / h; cam.updateProjectionMatrix(); draw();
  };
  ctl.addEventListener('change', draw);
  addEventListener('resize', resize);
  const lost = e => {e.preventDefault(); onLost?.(new Error('WebGL context lost (the GPU ran out of memory or the tab was in the background). Reload the page.'));};
  let onLost;
  canvas.addEventListener('webglcontextlost', lost);

  const mgr = new THREE.LoadingManager();
  const basisBlob = URL.createObjectURL(new Blob([basisJs]));
  mgr.setURLModifier(u => u.endsWith('basis_transcoder.js') ? basisBlob : u.endsWith('basis_transcoder.wasm') ? basisWasm : u);
  const ktx2 = new KTX2Loader(mgr).setTranscoderPath('/').detectSupport(r);
  const gltf = await new Promise((ok, no) => new GLTFLoader().setKTX2Loader(ktx2).setMeshoptDecoder(MeshoptDecoder)
    .load(glbUrl, ok, e => onProgress?.(e.lengthComputable ? e.loaded / e.total : 0.5), no));
  onProgress?.(1);
  const m = gltf.asset.extras?.madori;
  if (!m) throw new Error('This glb has no madori light maps (asset.extras.madori): it was not built by the bake, or by an older one.');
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
  const uni = {};
  for (const w of rows) {
    uni['t' + w.k] = {value: await tex(w.texture)};
    uni['c' + w.k] = {value: new THREE.Vector3()};
    w.on = true; w.level = w.level ?? 1;
    w.lamp = !!w.rgb;
    w.rgb = w.rgb ? new THREE.Color().setRGB(...w.rgb) : new THREE.Color(1, 1, 1);
  }
  // MeshStandardMaterial keeps normal map, roughness and the probe; the baked sum replaces its lightmap lookup
  const mix = rows.map(w => `c${w.k}*texture2D(t${w.k},uv).rgb`).join('+');
  const decl = rows.map(w => `uniform sampler2D t${w.k};uniform vec3 c${w.k};`).join('') + `vec3 mixLM(vec2 uv){return ${mix};}\n`;
  THREE.ShaderChunk.lights_fragment_maps = THREE.ShaderChunk.lights_fragment_maps
    .replace('texture2D( lightMap, vLightMapUv )', 'vec4( mixLM( vLightMapUv ), 1. )')
    .replace('iblIrradiance += getIBLIrradiance( geometryNormal );', ''); // the probe is for reflections only
  const patch = s => {Object.assign(s.uniforms, uni); s.fragmentShader = decl + s.fragmentShader; noExteriorLights(s);};
  const pmrem = new THREE.PMREMGenerator(r);
  const env = pmrem.fromEquirectangular(Object.assign(await tex(m.env.texture), {mapping: THREE.EquirectangularReflectionMapping})).texture;
  const fixtures = {}, lamps = [], solids = []; // solids: what hides a hotspot
  gltf.scene.traverse(o => {
    if (o.isLight) { // the lamp nodes stay (bindable) but the baked maps do the lighting
      o.visible = false;
      const id = o.userData.id ?? o.name.replace(/^lamp_/, '');
      lamps.push({id, entity: o.userData.entity || '', position: fromThree(o.getWorldPosition(new THREE.Vector3()))});
    }
    if (!o.isMesh) return;
    if (!o.name.startsWith('fixture_') && o.material.name !== 'glass' && !o.geometry.attributes.uv1) throw new Error(`Mesh ${o.name} has no light map UV (TEXCOORD_1).`);
    if (o.name.startsWith('fixture_')) {
      o.material = new THREE.MeshBasicMaterial();
      fixtures[o.name.slice(8)] = o.material;
      return;
    }
    const s = o.material;
    s.envMap = env; s.envMapIntensity = m.env.gain * EXPO;
    if (s.name === 'glass') {s.depthWrite = false; s.onBeforeCompile = noExteriorLights; s.customProgramCacheKey = () => 'madori-glass'; return;}
    solids.push(o);
    s.lightMap = uni.tB.value; s.lightMap.channel = 1;
    s.onBeforeCompile = patch;
    s.customProgramCacheKey = () => 'madori';
  });
  scene.add(gltf.scene);

  const views = Object.fromEntries(Object.entries({default: {position: m.camera.at, target: m.camera.look}, ...m.views}));
  const set = ({position, target}) => {cam.position.copy(toThree(position)); ctl.target.copy(toThree(target)); ctl.update();};
  set(views.default);

  const sunOn = exterior?.lat != null && exterior?.lon != null; // the sun drives the daylight map, the sky and the exterior light...
  let sunLive = false, dayMul = 1; // ...once the exterior is in: a flat shown alone keeps its baked daylight

  const apply = () => {
    const bg = scene.background.setRGB(0, 0, 0); // the glass shows the sky
    if (sunLive) bg.setRGB(0.002, 0.003, 0.008); // night sky
    for (const w of rows) {
      const on = (w.on ? w.level : 0) * (sunLive && w.id === 'daylight' ? dayMul : 1);
      uni['c' + w.k].value.set(w.rgb.r * GRADE.r, w.rgb.g * GRADE.g, w.rgb.b * GRADE.b).multiplyScalar(on * w.gain * EXPO * Math.PI); // irradiance = pi * baked radiance
      if (w.sky) bg.r += w.sky[0] * on * EXPO, bg.g += w.sky[1] * on * EXPO, bg.b += w.sky[2] * on * EXPO;
      if (fixtures[w.id]) fixtures[w.id].color.copy(w.rgb).multiplyScalar(on ? 8 + 8 * on : 0.03); // HDR: only these pass the bloom threshold
    }
    draw();
  };
  // exterior: a glb in metres (+X east, +Y up, north = -Z, origin at its lat/lon). Placed so its origin sits at `offset` in the flat, `floor` m below the
  // flat's floor, turned by `rotation`. Lit by one directional light (one shadow map, drawn when the sun moves) and a sky fill; the interior ignores both.
  const rot = THREE.MathUtils.degToRad(exterior?.rotation ?? 0);
  const origin = exterior ? toThree([...(exterior.offset ?? [0, 0]), -(exterior.floor ?? 0) * 100]) : null;
  const sun = {elevation: 45, azimuth: 180};
  let clock = exterior?.time ? new Date(exterior.time) : null;
  const sunLight = new THREE.DirectionalLight(), sky = new THREE.HemisphereLight();
  if (exterior) {
    Object.assign(sunLight.shadow, {mapSize: new THREE.Vector2(2048, 2048), bias: -0.0004, normalBias: 0.4, autoUpdate: false});
    Object.assign(sunLight.shadow.camera, {left: -170, right: 170, top: 170, bottom: -170, near: 1, far: 600});
    sunLight.castShadow = true;
    r.shadowMap.enabled = true;
    scene.add(sunLight, sunLight.target, sky);
    sunLight.target.position.copy(origin);
  }
  const updateSun = () => {
    if (!sunLive) return;
    const p = sunPosition(clock ?? new Date(), exterior.lat, exterior.lon), el = p.elevation, day = smoothstep(-4, 18, el), warm = smoothstep(2, 30, el);
    Object.assign(sun, {elevation: el, azimuth: p.azimuth});
    dayMul = day;
    if (origin) {
      sunLight.position.copy(origin).addScaledVector(new THREE.Vector3(...p.dir).applyAxisAngle(UP, rot), 250);
      sunLight.intensity = 6 * EXPO * smoothstep(0, 12, el);
      sunLight.color.setRGB(1, 0.6 + 0.36 * warm, 0.35 + 0.57 * warm);
      sunLight.shadow.needsUpdate = true;
      sky.intensity = (0.06 + 1.1 * day) * EXPO * Math.PI; // three divides by pi in the diffuse term
      sky.color.setRGB(0.25 + 0.5 * day, 0.32 + 0.53 * day, 0.6 + 0.4 * day);
      sky.groundColor.setRGB(0.55, 0.5, 0.45).multiplyScalar(0.25 + 0.75 * day);
    }
    apply();
  };
  let extLoaded = false;
  const loadExterior = async () => {
    if (!exterior?.glb) return false;
    try {
      const g = await new GLTFLoader().loadAsync(exterior.glb);
      // the flat sits inside the building the exterior extruded: cut that building out where the flat is (its bounding box, 4 cm wider)
      const box = new THREE.Box3().setFromObject(gltf.scene), hole = {uHoleLo: {value: box.min.clone().addScalar(-0.04)}, uHoleHi: {value: box.max.clone().addScalar(0.04)}};
      const carve = s => {
        Object.assign(s.uniforms, hole);
        s.vertexShader = 'varying vec3 vW;\n' + s.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvW = (modelMatrix * vec4(transformed, 1.)).xyz;');
        s.fragmentShader = 'varying vec3 vW;uniform vec3 uHoleLo;uniform vec3 uHoleHi;\n' + s.fragmentShader.replace('#include <clipping_planes_fragment>',
          '#include <clipping_planes_fragment>\nif (all(greaterThan(vW, uHoleLo)) && all(lessThan(vW, uHoleHi))) discard;');
      };
      // metalness 0: a glb mesh without a material is metallic by the glTF default, black without an env map
      g.scene.traverse(o => {if (o.isMesh) {o.castShadow = o.receiveShadow = true; o.material.metalness = 0; o.material.onBeforeCompile = carve; o.material.map && (o.material.map.anisotropy = 4);}});
      g.scene.position.copy(origin); g.scene.rotation.y = rot;
      scene.add(g.scene);
      extLoaded = true; sunLive = sunOn;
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
  let camVer = 0;
  ctl.addEventListener('change', () => camVer++);
  const occluded = (pos, t) => {
    let c = seen.get(pos);
    if (c?.v === camVer) return c.o;
    const d = t.clone().sub(cam.position), dist = d.length();
    ray.set(cam.position, d.divideScalar(dist)); ray.far = Math.max(0, dist - 0.25);
    seen.set(pos, c = {v: camVer, o: ray.intersectObjects(solids, false).length > 0});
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
  const street = exterior && (exterior.street ?? {position: [...(exterior.offset ?? [0, 0]), -(exterior.floor ?? 0) * 100 + 170], target: views.default.position});
  const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const intro = async () => {
    if (!street) return;
    const keys = exterior.window ? introKeys(street, exterior.window, views.default) : [street, views.default];
    if (reduced() || !extLoaded) {set(views.default); return;}
    const pc = new THREE.CatmullRomCurve3(keys.map(k => toThree(k.position)), false, 'centripetal'), tc = new THREE.CatmullRomCurve3(keys.map(k => toThree(k.target)), false, 'centripetal');
    const skip = () => {if (flying) {flying = false; off(); flyTo(views.default, 450);}}; // any input: land in the room
    const off = () => {for (const t of ['pointerdown', 'keydown', 'wheel']) removeEventListener(t, skip, true);};
    for (const t of ['pointerdown', 'keydown', 'wheel']) addEventListener(t, skip, true);
    flying = true;
    await go(e => {cam.position.copy(pc.getPoint(e)); ctl.target.copy(tc.getPoint(e));}, 7000);
    off(); flying = false;
  };

  const lightOf = id => rows.find(w => w.id === id);
  return {
    lamps, views,
    lights: rows,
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
    exteriorReady,
    sun,
    setTime(date) {clock = date ? new Date(date) : null; updateSun();},
    get quality() {return {post, dpr};},
    get adaptive() {return adaptive;},
    set adaptive(v) {adaptive = v;},
    get fps() {return gov.fps;},
    onQuality(cb) {qlisteners.add(cb); return () => qlisteners.delete(cb);},
    // draw continuously for `ms` while orbiting: the frame rate of the real scene on this device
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
      ctl.dispose(); composer.dispose(); pmrem.dispose(); ktx2.dispose(); r.dispose();
      URL.revokeObjectURL(basisBlob);
      listeners.clear(); qlisteners.clear();
    },
  };
}
