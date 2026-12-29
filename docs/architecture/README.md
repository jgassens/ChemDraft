# Architecture

The architecture follows the package boundaries in `AGENTS.md`.

The native document model belongs in `packages/chem-core`. Compatibility formats belong in `packages/cdx-compat`. Drawing engines, chemistry engines, native clipboard APIs, layout logic, shortcut routing, mechanism annotations, templates, plugins, and export orchestration each have separate package homes.

Key architecture notes:

- [perf-probe.md](perf-probe.md) — Bridge-gated timing logs for comparable macOS and Windows speed runs.
- `3d-spin-flatten.md` — Spin 3D flattening and placement architecture.
- [plugin-3d-chemistry.md](plugin-3d-chemistry.md) — Plugin 3D chemistry worker, model-token, and flattening boundary.
- `composited-page-editor-model.md`
- `dependency-inventory.md` — Dependency and vendored-binary inventory.
- `over-under-crossing-model.md`
- `export-engines-build-plan.md`
- `save-open-and-file-format.md`
- [native-document-compatibility.md](native-document-compatibility.md) — Feature-based native versions, strict legacy compatibility, preservation and safe forward-reading fallbacks.
- [model3d-storage.md](model3d-storage.md) — How a 3D Workshop model is saved in a molecule's open record, when it is outdated, and what released versions do with it.
- `design-language.md`
- `editor-adapter-hardening.md`
- `grouped-object-transform-entry.md`
- `molecule-growth-corpus.md` — Clean-room drawing-productivity research index.
- `native-art-toolbar-chrome-plan.md`
- `ocsr-engine.md` — Local structure-recognition engine boundary.
- `pointer-picking-hardening.md`
- `plugin-overlay-window.md` — A plugin's open canvas overlay as its own native window: Rust, the page, the messages, files, and drawings kept clear of it.
- `plugin-package-reading.md` — Reading a picked plugin ZIP and its checksum natively; threat model.
- `plugin-runtime.md` — Plugin host, panels, and worker lifecycle.
- `toolbar-command-map.md` — Custom toolbar asset-to-command mapping.
- `toolbars-and-toolsets.md`
- `ux-surfaces.md` — Metadata-only UX surface scaffold.
- `viewport-and-rulers.md`
- `image-acquisition.md`
- [tables.md](tables.md) — Native table model, layout, editing, clipboard, export and agent insertion.
