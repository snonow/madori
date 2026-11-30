// ?debug: a raw panel over the engine, one row per baked light map (the old engine test page).
export function debugPanel(viewer) {
  const panel = Object.assign(document.createElement('div'), {
    style: 'position:fixed;top:8px;right:8px;z-index:9;background:#000b;color:#eee;font:13px system-ui;padding:6px 10px;border-radius:8px;max-width:calc(100vw - 36px)',
  });
  const add = (html, bind) => {
    const l = document.createElement('label');
    l.style.cssText = 'display:grid;grid-template-columns:20px 110px 90px 32px;gap:6px;align-items:center;margin:4px 0';
    l.innerHTML = html; bind(...l.children); panel.append(l);
  };
  for (const w of viewer.lights) {
    add(`<input type=checkbox checked><span>${w.id}</span><input type=range min=0 max=2 step=0.05 value=${w.level}>`
      + (w.lamp ? `<input type=color value="#${w.rgb.getHexString()}">` : '<span></span>'), (on, _, lv, co) => {
      on.oninput = () => viewer.setLight(w.id, { on: on.checked });
      lv.oninput = () => viewer.setLight(w.id, { intensity: +lv.value });
      if (w.lamp) co.oninput = () => viewer.setLight(w.id, { rgb: co.value });
    });
  }
  add(`<input type=checkbox ${viewer.post ? 'checked' : ''}><span>post-processing</span>`, (on) => { on.oninput = () => viewer.setPost(on.checked); });
  document.body.append(panel);
}
