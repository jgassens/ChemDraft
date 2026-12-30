// @vitest-environment jsdom
// Pointer grid shard: drawing "subscript-labels", tool part 2 of 2 (see gridSuite.ts).
import { vi } from "vitest";
import { registerGridSuite } from "./gridSuite";

vi.mock("../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("@scena/react-ruler", () => ({ default: () => null }));

registerGridSuite("subscript-labels", 1);
