// Baked light (ADR 0002) on PBR materials: diffuse = albedo * sum(map_i * rgb_i * level_i), specular from a baked probe.
// Render on demand only. Coordinates in this API are the yaml's: cm, x right, y forward, z up.
import * as THREE from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {KTX2Loader} from 'three/addons/loaders/KTX2Loader.js';
import {MeshoptDecoder} from 'three/addons/libs/meshopt_decoder.module.js';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {EffectComposer, RenderPass, EffectPass, BloomEffect, VignetteEffect, SMAAEffect, ToneMappingEffect, ToneMappingMode} from 'postprocessing';
import {N8AOPostPass} from 'n8ao';
// the basis transcoder travels inside the html: the loader fetches these two names, we hand it data/blob urls
import basisJs from 'three/addons/libs/basis/basis_transcoder.js?raw';
import basisWasm from 'three/addons/libs/basis/basis_transcoder.wasm?url';

const GRADE = new THREE.Color(1.04, 1, 0.93); // warm-neutral grade, applied to every light
const EXPO = 0.7; // three's AgX runs brighter than Blender's at equal exposure
// yaml (x, y, z) cm <-> three (x, z, -y) m
const toThree = p => new THREE.Vector3(p[0], p[2], -p[1]).divideScalar(100);
const fromThree = p => [p.x * 100, -p.z * 100, p.y * 100];
const ease = t => t < .5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;

/**
 * createViewer({canvas, glbUrl, quality: {low, post, pixelRatio}, onProgress(0..1)}) -> Promise<viewer>
 * viewer: lamps [{id, entity, position}], lights [{id, lamp, on, intensity, rgb}], views {name: {position, target}},
 *   setLight(id, {on, intensity, rgb}), setPost(on), pick(x, y) -> lampId|null, project(pos) -> {x, y, visible},
 *   flyTo({position, target}, ms), onRender(cb), dispose().  x, y are canvas pixels.
 * Rejects with a readable Error when the glb is not what the bake makes or the first frame is black.
 */
export async function createViewer({canvas, glbUrl, quality = {}, onProgress}) {
  // low (phones, <= 4 GB): no post-processing, pixel ratio <= 1.5, half-size light maps; auto unless asked
  const low = quality.low ?? (matchMedia('(pointer:coarse)').matches || (navigator.deviceMemory || 8) <= 4);
  let post = quality.post ?? !low;
  const r = new THREE.WebGLRenderer({canvas, antialias: true, powerPreference: 'high-performance'});
  r.toneMapping = THREE.AgXToneMapping; // low quality; the post path tone-maps in the composer
  r.setPixelRatio(quality.pixelRatio ?? Math.min(devicePixelRatio, low ? 1.5 : 2));
  const scene = new THREE.Scene();
  scene.background = new THREE.Color();
  const cam = new THREE.PerspectiveCamera(57.5, 1, 0.05, 100);
  const ctl = new OrbitControls(cam, canvas); // no damping: damping needs a loop

  // post-processing: N8AO, bloom (only the HDR emissive fixtures pass the threshold), vignette, AgX, then SMAA
  const composer = new EffectComposer(r, {frameBufferType: THREE.HalfFloatType});
  const ao = new N8AOPostPass(scene, cam, 1, 1);
  Object.assign(ao.configuration, {aoRadius: 0.35, distanceFalloff: 0.4, intensity: 2, gammaCorrection: false});
  composer.addPass(new RenderPass(scene, cam));
  composer.addPass(ao);
  composer.addPass(new EffectPass(cam, new BloomEffect({luminanceThreshold: 2, luminanceSmoothing: 0.2, intensity: 1.1, mipmapBlur: true}),
    new VignetteEffect({offset: 0.3, darkness: 0.5}), new ToneMappingEffect({mode: ToneMappingMode.AGX})));
  composer.addPass(new EffectPass(cam, new SMAAEffect()));
  const listeners = new Set();
  const draw = () => {post ? composer.render() : r.render(scene, cam); listeners.forEach(f => f());};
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
  const patch = s => {Object.assign(s.uniforms, uni); s.fragmentShader = decl + s.fragmentShader;};
  const pmrem = new THREE.PMREMGenerator(r);
  const env = pmrem.fromEquirectangular(Object.assign(await tex(m.env.texture), {mapping: THREE.EquirectangularReflectionMapping})).texture;
  const fixtures = {}, lamps = [];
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
    if (s.name === 'glass') {s.depthWrite = false; return;}
    s.lightMap = uni.tB.value; s.lightMap.channel = 1;
    s.onBeforeCompile = patch;
    s.customProgramCacheKey = () => 'madori';
  });
  scene.add(gltf.scene);

  const views = Object.fromEntries(Object.entries({default: {position: m.camera.at, target: m.camera.look}, ...m.views}));
  const set = ({position, target}) => {cam.position.copy(toThree(position)); ctl.target.copy(toThree(target)); ctl.update();};
  set(views.default);

  const apply = () => {
    const bg = scene.background.setRGB(0, 0, 0); // the glass shows the sky
    for (const w of rows) {
      const on = w.on ? w.level : 0;
      uni['c' + w.k].value.set(w.rgb.r * GRADE.r, w.rgb.g * GRADE.g, w.rgb.b * GRADE.b).multiplyScalar(on * w.gain * EXPO * Math.PI); // irradiance = pi * baked radiance
      if (w.sky) bg.r += w.sky[0] * on * EXPO, bg.g += w.sky[1] * on * EXPO, bg.b += w.sky[2] * on * EXPO;
      if (fixtures[w.id]) fixtures[w.id].color.copy(w.rgb).multiplyScalar(on ? 4 + 6 * on : 0.03); // HDR: only these bloom
    }
    draw();
  };
  resize();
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

  let raf = 0;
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
    pick(x, y) {
      let best = null, d = 32; // px
      for (const l of lamps) {
        const p = this.project(l.position);
        const e = Math.hypot(p.x - x, p.y - y);
        if (p.visible && e < d) best = l.id, d = e;
      }
      return best;
    },
    project(pos) {
      const p = toThree(pos).project(cam), w = canvas.clientWidth, h = canvas.clientHeight;
      const x = (p.x + 1) / 2 * w, y = (1 - p.y) / 2 * h;
      return {x, y, visible: p.z > -1 && p.z < 1 && x >= 0 && x <= w && y >= 0 && y <= h};
    },
    flyTo({position, target}, ms = 800) {
      cancelAnimationFrame(raf);
      const p0 = cam.position.clone(), t0 = ctl.target.clone(), p1 = toThree(position), t1 = toThree(target), s = performance.now();
      const step = now => {
        const k = ms > 0 ? Math.min(1, (now - s) / ms) : 1, e = ease(k);
        cam.position.lerpVectors(p0, p1, e); ctl.target.lerpVectors(t0, t1, e); ctl.update();
        if (k < 1) raf = requestAnimationFrame(step);
      };
      raf = requestAnimationFrame(step);
    },
    onRender(cb) {listeners.add(cb); return () => listeners.delete(cb);},
    onContextLost(cb) {onLost = cb;},
    dispose() {
      cancelAnimationFrame(raf);
      removeEventListener('resize', resize);
      canvas.removeEventListener('webglcontextlost', lost);
      ctl.dispose(); composer.dispose(); pmrem.dispose(); ktx2.dispose(); r.dispose();
      URL.revokeObjectURL(basisBlob);
      listeners.clear();
    },
  };
}
