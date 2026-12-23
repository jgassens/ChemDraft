// Test-only hooks. Kept out of the package barrel (index.ts) so no caller depends on them.
export { longestNativePathWorkForTesting } from "./graph";
export { scanPieces as wrapPiecesWorkForTesting } from "./reactionLabelWrap";
export { tableWithType10, typeTenSpellings } from "./typeTenTables.fixture";
