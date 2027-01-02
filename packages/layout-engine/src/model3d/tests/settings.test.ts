import { expect, it } from "vitest";
import { cleanModel3DSettings } from "../settings";

it("defaults missing and invalid fields independently", () => {
  const defaults = { style: "ball-stick", look: "flat", hydrogens: "all", atomLabels: "none",
    depthFade: 0.35, perspective: 0.2, background: "none", chargeHalo: "on" };
  for (const input of [null, [], false, { style: "x", depthFade: Infinity, perspective: NaN, look: 2 }]) {
    expect(cleanModel3DSettings(input)).toEqual(defaults);
  }
  expect(cleanModel3DSettings({ depthFade: -1, perspective: 2, look: "glossy", extra: 1 }))
    .toEqual({ ...defaults, depthFade: 0, perspective: 1, look: "glossy" });
});

it("takes the charge halo as on when it is missing or anything but off", () => {
  for (const chargeHalo of [undefined, "auto", "ON", true, null, 0]) expect(cleanModel3DSettings({ chargeHalo }).chargeHalo).toBe("on");
  expect(cleanModel3DSettings({ chargeHalo: "on" }).chargeHalo).toBe("on");
  expect(cleanModel3DSettings({ chargeHalo: "off" }).chargeHalo).toBe("off");
});
