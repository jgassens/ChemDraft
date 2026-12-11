// The kept reader tests take the reader for text from outside the app from here. In the ordinary
// run it is the release reader; a later package makes the strict run (`--mode strict-mol`) use
// the strict reader.
import { detectMolfileFormat, extractRxnMolfileBlocks, parseMolfileGraph } from "../index";

export const strictRun = import.meta.env.MODE === "strict-mol";
export const releaseReaderRun = !strictRun;

export const outsideReaderUnderTest: {
  parseMolfileGraph: typeof parseMolfileGraph;
  detectMolfileFormat: typeof detectMolfileFormat;
  extractRxnMolfileBlocks: typeof extractRxnMolfileBlocks;
} = { parseMolfileGraph, detectMolfileFormat, extractRxnMolfileBlocks };
