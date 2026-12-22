// HACS Lovelace card. Receives `hass`, reuses hass.connection (no token handling).
import './madori-view.js';
import { createRegistry } from '../../sources/core.js';
import { haSource } from '../../sources/ha.js';
import { normalizeBindings } from './logic.js';

class MadoriCard extends HTMLElement {
  setConfig(c) {
    if (!c?.glb || !c.bindings) throw new Error('madori-card needs `glb` and `bindings`');
    this._config = { ...c, bindings: normalizeBindings(c.bindings) };
  }
  set hass(hass) {
    if (this._view) return; // the websocket connection is stable; state arrives through subscribe
    const view = (this._view = document.createElement('madori-view'));
    view.style.height = this._config.height ?? '480px';
    view.config = { lang: hass.language, ...this._config };
    view.assetUrl = (path) => hass.hassUrl(path); // camera stills and streams through Home Assistant's camera proxy
    const source = haSource({ connection: hass.connection });
    view.registry = createRegistry([source], this._config.bindings);
    view.ask = (text) => source.ask(text, hass.language);
    view.moreInfo = (entityId) => this.dispatchEvent(new CustomEvent('hass-more-info', { detail: { entityId }, bubbles: true, composed: true }));
    this.append(view);
  }
  getCardSize() { return 8; }
  static getStubConfig() { return { glb: '/local/home.glb', bindings: { 'light.example_lamp': 'light' }, scenes: [] }; }
}
customElements.define('madori-card', MadoriCard);
(window.customCards ??= []).push({ type: 'madori-card', name: 'Madori', description: '3D twin of your home' });
