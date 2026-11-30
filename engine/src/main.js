// The page: loading bar, error overlay hooks (index.html), auto quality and a debug panel on top of createViewer.
// ?glb=path.glb picks the model, ?cam=x,y,z,tx,ty,tz (cm) the view, ?view=name a named view, ?post=0|1 and ?low=0|1 override the auto quality.
import {createViewer} from './viewer.js';

const q = new URLSearchParams(location.search);
// low: touch or <= 4 GB devices start without post-processing, at pixel ratio <= 1.5 and with half-size light maps
const low = q.get('low') ? q.get('low') === '1' : matchMedia('(pointer:coarse)').matches || (navigator.deviceMemory || 8) <= 4;
const bar = document.getElementById('bar');
const canvas = document.createElement('canvas');
document.body.prepend(canvas);
const viewer = await createViewer({
  canvas, glbUrl: q.get('glb') || 'sample-flat.glb', quality: {low, post: q.get('post') ? q.get('post') === '1' : undefined},
  onProgress: f => {bar.style.width = 100 * f + '%';},
});
viewer.onContextLost(madoriFail);
setTimeout(() => bar.remove(), 400);
const c = q.get('cam')?.split(',').map(Number);
const v = c ? {position: c.slice(0, 3), target: c.slice(3)} : viewer.views[q.get('view')];
if (v) viewer.flyTo(v, 0);

const panel = document.getElementById('p');
const add = (html, bind) => {const l = document.createElement('label'); l.innerHTML = html; bind(...l.children); panel.append(l);};
for (const w of viewer.lights) {
  add(`<input type=checkbox checked><span>${w.id}</span><input type=range min=0 max=2 step=0.05 value=${w.level}>`
    + (w.lamp ? `<input type=color value="#${w.rgb.getHexString()}">` : '<span></span>'), (on, _, lv, co) => {
    on.oninput = () => viewer.setLight(w.id, {on: on.checked});
    lv.oninput = () => viewer.setLight(w.id, {intensity: +lv.value});
    if (w.lamp) co.oninput = () => viewer.setLight(w.id, {rgb: co.value});
  });
}
add(`<input type=checkbox ${viewer.post ? 'checked' : ''}><span>post-processing</span>`, on => {on.oninput = () => viewer.setPost(on.checked);});
window.madori = viewer; // for the UI layer and headless tests
window.madoriReady = true;
