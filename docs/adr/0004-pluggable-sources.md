# 4. Pluggable state sources

A source emits `{id, state, attributes}` and accepts `act(id, action, params)`. The YAML binds an object to a
source id and an effect: `light`, `glow`, `tint`, `label` or `presence`. Home Assistant is the first source
(the `hass` object in the card, OAuth in the app); others can be added without touching the engine.
