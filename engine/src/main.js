// Baked light (ADR 0002) on PBR materials: diffuse = albedo * sum(map_i * rgb_i * level_i), specular from a baked probe.
// Render on demand only. ?glb=path.glb picks the model, ?cam=x,y,z,tx,ty,tz (cm) the view, ?post=0|1 and ?low=0|1 override the auto quality.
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

const bar = document.getElementById('bar');
const q = new URLSearchParams(location.search);
const url = q.get('glb') || 'sample-flat.glb';
// low: touch or <= 4 GB devices start without post-processing, at pixel ratio <= 1.5 and with half-size light maps
const low = q.get('low') ? q.get('low') === '1' : matchMedia('(pointer:coarse)').matches || (navigator.deviceMemory || 8) <= 4;
const EXPO = 0.7; // three's AgX runs brighter than Blender's at equal exposure
const r = new THREE.WebGLRenderer({antialias: true, powerPreference: 'high-performance'});
r.toneMapping = THREE.AgXToneMapping; // low quality; the post path tone-maps in the composer
r.setPixelRatio(Math.min(devicePixelRatio, low ? 1.5 : 2));
document.body.prepend(r.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color();
const cam = new THREE.PerspectiveCamera(57.5, 1, 0.05, 100);
const ctl = new OrbitControls(cam, r.domElement); // no damping: damping needs a loop

// post-processing: N8AO, bloom (only the HDR emissive fixtures pass the threshold), vignette, AgX, then SMAA
const composer = new EffectComposer(r, {frameBufferType: THREE.HalfFloatType});
const ao = new N8AOPostPass(scene, cam, 1, 1);
Object.assign(ao.configuration, {aoRadius: 0.35, distanceFalloff: 0.4, intensity: 2, gammaCorrection: false});
composer.addPass(new RenderPass(scene, cam));
composer.addPass(ao);
composer.addPass(new EffectPass(cam, new BloomEffect({luminanceThreshold: 2, luminanceSmoothing: 0.2, intensity: 1.1, mipmapBlur: true}),
  new VignetteEffect({offset: 0.3, darkness: 0.5}), new ToneMappingEffect({mode: ToneMappingMode.AGX})));
composer.addPass(new EffectPass(cam, new SMAAEffect()));
let post = q.get('post') ? q.get('post') === '1' : !low;
const draw = () => post ? composer.render() : r.render(scene, cam);
ctl.addEventListener('change', draw);
const resize = () => {r.setSize(innerWidth, innerHeight); composer.setSize(innerWidth, innerHeight); cam.aspect = innerWidth / innerHeight; cam.updateProjectionMatrix(); draw();};
addEventListener('resize', resize);

const mgr = new THREE.LoadingManager();
const basisBlob = URL.createObjectURL(new Blob([basisJs]));
mgr.setURLModifier(u => u.endsWith('basis_transcoder.js') ? basisBlob : u.endsWith('basis_transcoder.wasm') ? basisWasm : u);
const ktx2 = new KTX2Loader(mgr).setTranscoderPath('/').detectSupport(r);
const loader = new GLTFLoader().setKTX2Loader(ktx2).setMeshoptDecoder(MeshoptDecoder);
const gltf = await new Promise((ok, no) => loader.load(url, ok, e => {bar.style.width = (e.lengthComputable ? 100 * e.loaded / e.total : 50) + '%';}, no));
bar.style.width = '100%';
setTimeout(() => bar.remove(), 400);
const m = gltf.asset.extras.madori;
// 8-bit sRGB images hold linear light; no mipmaps, so lightmap islands do not bleed into each other
const half = t => {
  const im = t.image, c = document.createElement('canvas');
  c.width = im.width >> 1; c.height = im.height >> 1;
  c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
  t.image = c; t.needsUpdate = true;
  im.close?.();
  return t;
};
const tex = async (i, small) => Object.assign(small && low ? half(await gltf.parser.getDependency('texture', i)) : await gltf.parser.getDependency('texture', i), {colorSpace: THREE.SRGBColorSpace, generateMipmaps: false, minFilter: THREE.LinearFilter});
// rows: base (ambient), daylight, then one per lamp; k = uniform suffix
const rows = [{k: 'B', id: 'ambient', ...m.base}, {k: 'D', id: 'daylight', ...m.daylight}, ...Object.entries(m.lamps).map(([id, l], i) => ({k: i, id, ...l}))];
const uni = {};
for (const w of rows) {
  uni['t' + w.k] = {value: await tex(w.texture, true)};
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
const env = pmrem.fromEquirectangular(Object.assign(await tex(m.env.texture, true), {mapping: THREE.EquirectangularReflectionMapping})).texture;
const fixtures = {};
gltf.scene.traverse(o => {
  if (o.isLight) o.visible = false; // the lamp nodes stay (bindable) but the baked maps do the lighting
  if (!o.isMesh) return;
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

// blender (x, y, z) -> three (x, z, -y), cm -> m
const v = p => new THREE.Vector3(p[0], p[2], -p[1]).divideScalar(100);
const c = q.get('cam') ? q.get('cam').split(',').map(Number) : [...m.camera.at, ...m.camera.look];
cam.position.copy(v(c.slice(0, 3)));
ctl.target.copy(v(c.slice(3)));

const apply = () => {
  const bg = scene.background.setRGB(0, 0, 0); // the glass shows the sky
  for (const w of rows) {
    const on = w.on ? w.level : 0;
    uni['c' + w.k].value.set(w.rgb.r, w.rgb.g, w.rgb.b).multiplyScalar(on * w.gain * EXPO * Math.PI); // irradiance = pi * baked radiance
    if (w.sky) bg.r += w.sky[0] * on * EXPO, bg.g += w.sky[1] * on * EXPO, bg.b += w.sky[2] * on * EXPO;
    if (fixtures[w.id]) fixtures[w.id].color.copy(w.rgb).multiplyScalar(on ? 4 + 6 * on : 0.03); // HDR: only these bloom
  }
  draw();
};
const panel = document.getElementById('p');
const add = (w, html, bind) => {const l = document.createElement('label'); l.innerHTML = html; bind(...l.children); panel.append(l);};
for (const w of rows) {
  add(w, `<input type=checkbox checked><span>${w.id}</span><input type=range min=0 max=2 step=0.05 value=${w.level}>`
    + (w.lamp ? `<input type=color value="#${w.rgb.getHexString(THREE.SRGBColorSpace)}">` : '<span></span>'), (on, _, lv, co) => {
    on.oninput = () => {w.on = on.checked; apply();};
    lv.oninput = () => {w.level = +lv.value; apply();};
    if (w.lamp) co.oninput = () => {w.rgb.set(co.value); apply();};
  });
}
add(null, `<input type=checkbox ${post ? 'checked' : ''}><span>post-processing</span>`, on => {on.oninput = () => {post = on.checked; draw();};});
ctl.update();
resize();
apply();

r.domElement.addEventListener('webglcontextlost', e => {e.preventDefault(); madoriFail('WebGL context lost (the GPU ran out of memory or the tab was in the background). Reload the page.');});
window.madoriReady = true;
