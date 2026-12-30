// @vitest-environment jsdom
// Pointer grid with the ring inspector open: drawing "fused-rings", tool part 2 of 2 (see gridSuite.ts).
import { vi } from "vitest";
import { registerRingSuite } from "./gridSuite";

vi.mock("../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("@scena/react-ruler", () => ({ default: () => null }));

registerRingSuite("fused-rings", 1);
