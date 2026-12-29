// @vitest-environment jsdom
// Pointer grid shard: drawing "metal-ligand", tool part 1 of 2 (see gridSuite.ts).
import { vi } from "vitest";
import { registerGridSuite } from "./gridSuite";

vi.mock("../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("@scena/react-ruler", () => ({ default: () => null }));

registerGridSuite("metal-ligand", 0);
