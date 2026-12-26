// @vitest-environment jsdom

import { describe, expect, it } from "vitest";

import { butanolSpectrum, copyOf, manySignalsSpectrum } from "./nmrSpectrumCopy.testUtils";
import { checkedSpectrumSelection, MAX_SPECTRUM_SELECTION_OBJECTS } from "./spectrumSelectionCheck";

type Payload = Record<string, unknown> & { objects: Record<string, unknown>[] };
const good = copyOf(butanolSpectrum()).selectionText!;
const changed = (change: (payload: Payload) => void): string => {
  const payload = JSON.parse(good) as Payload;
  change(payload);
  return JSON.stringify(payload);
};
const groupOf = (payload: Payload) => payload.objects.find((object) => object.type === "group")!;

describe("the check of a spectrum copy sent from the NMR window", () => {
  it("returns the checked payload written again, the same objects and selection as were sent", async () => {
    const checked = await checkedSpectrumSelection(good);
    expect(checked).toBeDefined();
    const sent = JSON.parse(good) as Payload;
    const back = JSON.parse(checked!) as Payload;
    expect(Object.keys(back).sort()).toEqual(["bounds", "kind", "objects", "selectionIds", "version"]);
    expect(back.selectionIds).toEqual(sent.selectionIds);
    expect(back.bounds).toEqual(sent.bounds);
    expect(back.objects.map((object) => object.id)).toEqual(sent.objects.map((object) => object.id));
    expect(back.objects.map((object) => object.type)).toEqual(sent.objects.map((object) => object.type));
  });

  it("accepts a figure of 300 signals", async () => {
    const text = copyOf(manySignalsSpectrum(300)).selectionText;
    expect(text).toBeDefined();
    const checked = await checkedSpectrumSelection(text);
    expect(checked).toBeDefined();
    expect((JSON.parse(checked!) as Payload).objects.length).toBeLessThanOrEqual(MAX_SPECTRUM_SELECTION_OBJECTS);
  });

  it("does not write what it did not check: top-level warnings, version headers and extra fields", async () => {
    const text = changed((payload) => {
      payload.warnings = ["a warning that is not the checked kind"];
      payload.formatVersion = "1.0.0";
      payload.minAppVersion = "1.0.0";
      payload.extra = { anything: 1 };
    });
    const checked = await checkedSpectrumSelection(text);
    expect(checked).toBeDefined();
    for (const word of ["a warning", "formatVersion", "minAppVersion", "extra", "anything"]) expect(checked!.includes(word), word).toBe(false);
    const back = JSON.parse(checked!) as Payload;
    expect(Object.keys(back).sort()).toEqual(["bounds", "kind", "objects", "selectionIds", "version"]);
    for (const object of back.objects.filter((entry) => entry.type !== "group")) {
      expect(object.compatibility).toEqual({ sourceFormat: "chemdraft-native", warnings: [], unknown: {} });
    }
  });

  it.each([
    ["an object that the group does not list", (payload: Payload) => {
      (groupOf(payload).childObjectIds as string[]).pop();
    }],
    ["a second object with the id of a part", (payload: Payload) => {
      payload.objects.push({ ...payload.objects[0]! });
    }],
    ["a part the group lists but the copy lacks", (payload: Payload) => {
      (groupOf(payload).childObjectIds as string[]).push("nmr-spectrum-path-9999");
    }],
    ["a part listed twice", (payload: Payload) => {
      const ids = groupOf(payload).childObjectIds as string[];
      ids.push(ids[0]!);
    }],
    ["a selection of something besides the group", (payload: Payload) => {
      payload.selectionIds = [payload.objects[0]!.id as string];
    }],
    ["a field of the format that an object does not have", (payload: Payload) => {
      payload.objects[0]!.anotherField = "not a field of the format";
    }],
    ["unknown fields kept in an object's compatibility", (payload: Payload) => {
      payload.objects[0]!.compatibility = { sourceFormat: "chemdraft-native", warnings: [], unknown: { smuggled: "payload" } };
    }],
    ["bounds that are not numbers", (payload: Payload) => {
      (payload.bounds as Record<string, unknown>).width = null;
    }]
  ])("refuses %s", async (_name, change) => {
    await expect(checkedSpectrumSelection(changed(change))).resolves.toBeUndefined();
  });
});
