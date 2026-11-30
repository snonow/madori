import test from "node:test";
import assert from "node:assert/strict";
import { sunPosition } from "./sun.js";

// Reference values: NOAA solar calculator, Greenwich (51.4779N, 0W).
test("summer solstice solar noon, Greenwich: ~62 deg elevation, due south", () => {
  const s = sunPosition(new Date("2024-06-21T12:01:00Z"), 51.4779, 0);
  assert.ok(Math.abs(s.elevation - 61.97) < 1, s.elevation);
  assert.ok(Math.abs(s.azimuth - 180) < 1, s.azimuth);
  assert.ok(s.dir[1] > 0.88 && s.dir[2] > 0, "high sun, south = +Z");
});

test("equinox noon at the equator: sun near zenith", () => {
  const s = sunPosition(new Date("2024-03-20T12:07:00Z"), 0, 0);
  assert.ok(s.elevation > 89, s.elevation);
});

test("midnight sun below horizon", () => {
  assert.ok(sunPosition(new Date("2024-06-21T00:00:00Z"), 48.85, 2.35).elevation < 0);
});
