// ?debug: a raw panel over the engine, one row per baked light map (the old engine test page).
// Rows are built from DOM nodes: a lamp id comes from the glb and is text, never markup.
const el = (tag, props = {}) => Object.assign(document.createElement(tag), props);

export function debugPanel(viewer) {
  const panel = el('div', { style: 'position:fixed;top:8px;right:8px;z-index:9;background:#000b;color:#eee;font:13px system-ui;padding:6px 10px;border-radius:8px;max-width:calc(100vw - 36px)' });
  const add = (...cells) => {
    const l = el('label', { style: 'display:grid;grid-template-columns:20px 110px 90px 32px;gap:6px;align-items:center;margin:4px 0' });
    l.append(...cells); panel.append(l);
  };
  for (const w of viewer.lights) {
    const on = el('input', { type: 'checkbox', checked: true, oninput: () => viewer.setLight(w.id, { on: on.checked }) });
    const lv = el('input', { type: 'range', min: 0, max: 2, step: 0.05, value: w.level, oninput: () => viewer.setLight(w.id, { intensity: +lv.value }) });
    const co = w.lamp ? el('input', { type: 'color', value: '#' + w.rgb.getHexString(), oninput: () => viewer.setLight(w.id, { rgb: co.value }) }) : el('span');
    add(on, el('span', { textContent: w.id }), lv, co);
  }
  const post = el('input', { type: 'checkbox', checked: viewer.post, oninput: () => viewer.setPost(post.checked) });
  add(post, el('span', { textContent: 'post-processing' }));
  document.body.append(panel);
}
