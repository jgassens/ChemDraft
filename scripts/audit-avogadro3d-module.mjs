import { readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export function matchesForbiddenPattern(source, pattern) {
  let code = "";
  let quote;
  let escaped = false;

  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (quote) {
      code += character;
      if (escaped) {
        escaped = false;
      } else if (character === "\\" && quote === '"') {
        escaped = true;
      } else if (character === quote) {
        if (quote === "'" && source[index + 1] === "'") {
          code += source[index + 1];
          index += 1;
        } else {
          quote = undefined;
        }
      }
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      code += character;
    } else if (character === "#") {
      while (index + 1 < source.length && source[index + 1] !== "\n" && source[index + 1] !== "\r") index += 1;
    } else {
      code += character;
    }
  }

  return pattern.test(code);
}

function audit() {
  const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
  const adapterRoot = join(repoRoot, "packages", "avogadro3d-adapter");
  const failures = [];

  function readText(path) {
    try {
      return readFileSync(path, "utf8");
    } catch {
      failures.push(`Missing required Avogadro 3D module file: ${relative(repoRoot, path).replaceAll("\\", "/")}`);
      return "";
    }
  }

  const cmake = readText(join(adapterRoot, "vendor", "cmake", "CMakeLists.txt"));
  const workflow = readText(join(repoRoot, ".github", "workflows", "engine3d-module.yml"));
  const pins = readText(join(adapterRoot, "src", "pins.ts"));
  const buildDoc = readText(join(adapterRoot, "vendor", "BUILD.md"));
  const linkMap = readText(join(adapterRoot, "vendor", "link-map.txt"));
  const notice = readText(join(repoRoot, "NOTICE"));

  for (const snippet of [
    "EIGEN_MPL2_ONLY",
    "CHEMDRAFT_AVOGADRO3D_USE_AVOGADRO_CALC=1",
    "CHEMDRAFT_AVOGADRO3D_AVOGADRO_COMMIT",
    "-fwasm-exceptions",
    "-sFILESYSTEM=0",
    "Avogadro::Core",
    "Avogadro::Calc"
  ]) {
    if (!cmake.includes(snippet)) failures.push(`Missing module CMake guard: ${snippet}`);
  }

  for (const pattern of [
    /-pthread/i,
    /OpenBabel/i,
    /USE_QT=ON/i,
    /USE_OPENGL=ON/i,
    /USE_PYTHON=ON/i,
    /GPL_PLUGINS[^\n]*\bON\b/i
  ]) {
    if (matchesForbiddenPattern(cmake, pattern)) failures.push(`Forbidden module CMake pattern matched: ${pattern}`);
  }

  for (const snippet of ["-DUSE_QT=OFF", "-DUSE_OPENGL=OFF", "-DUSE_PYTHON=OFF", "-fwasm-exceptions", "EIGEN_MPL2_ONLY"]) {
    if (!workflow.includes(snippet)) failures.push(`Missing wasm-build guard: ${snippet}`);
  }
  if (matchesForbiddenPattern(workflow, /-pthread/i)) failures.push("The wasm-build workflow must not enable -pthread.");

  const commits = pins.match(/(?<![0-9a-f])[0-9a-f]{40}(?![0-9a-f])/g) ?? [];
  if (commits.length !== 1) {
    failures.push(`src/pins.ts must name exactly one 40-hex avogadrolibs commit; found ${commits.length}.`);
  } else if (!buildDoc.includes(commits[0])) {
    failures.push(`vendor/BUILD.md does not name the avogadrolibs commit ${commits[0]}.`);
  }

  const components = [
    {
      name: "avogadrolibs Core + Calc",
      license: "avogadrolibs-LICENSE.txt",
      patterns: [/\/lib(?:Core|Calc)\.a\(/]
    },
    {
      name: "Emscripten runtime and JavaScript glue",
      license: "emscripten-LICENSE.txt",
      patterns: [/\/lib(?:embind-rtti|stubs|noexit)\.a\(/, /^glue: avogadro3d\.js\b/]
    },
    {
      name: "musl libc",
      license: "musl-COPYRIGHT.txt",
      patterns: [/\/libc\.a\(/]
    },
    {
      name: "libc++",
      license: "libcxx-LICENSE.txt",
      patterns: [/\/libc\+\+-legacyexcept\.a\(/]
    },
    {
      name: "libc++abi",
      license: "libcxxabi-LICENSE.txt",
      patterns: [/\/libc\+\+abi-legacyexcept\.a\(/]
    },
    {
      name: "compiler-rt",
      license: "compiler-rt-LICENSE.txt",
      patterns: [/\/libcompiler_rt-legacysjlj\.a\(/]
    },
    {
      name: "libunwind",
      license: "libunwind-LICENSE.txt",
      patterns: [/\/libunwind-legacyexcept\.a\(/]
    },
    {
      name: "dlmalloc",
      license: "dlmalloc-NOTICE.txt",
      patterns: [/\/libdlmalloc\.a\(/]
    },
    {
      name: "Eigen 5.0.1",
      license: "Eigen-COPYING.MPL2.txt",
      patterns: []
    },
    {
      name: "CppNumericalSolvers (cppoptlib)",
      license: "cppoptlib-LICENSE.txt",
      patterns: []
    }
  ];
  const firstParty = {
    name: "ChemDraft Interactive 3D session code",
    patterns: [/main\.cpp\.o$/]
  };
  const required = new Set(["Eigen 5.0.1", "CppNumericalSolvers (cppoptlib)"]);

  for (const entry of linkMap.split("\n").map(line => line.trim()).filter(Boolean)) {
    if (/gemmi/i.test(entry)) failures.push(`link-map.txt names forbidden gemmi code: ${entry}`);
    if (firstParty.patterns.some(pattern => pattern.test(entry))) continue;
    const component = components.find(candidate => candidate.patterns.some(pattern => pattern.test(entry)));
    if (!component) {
      failures.push(`link-map.txt names ${entry}, which has no license entry in scripts/audit-avogadro3d-module.mjs`);
    } else {
      required.add(component.name);
    }
  }

  for (const component of components) {
    if (!required.has(component.name)) continue;
    const licensePath = join(adapterRoot, "vendor", "licenses", component.license);
    let text = "";
    try {
      text = readFileSync(licensePath, "utf8");
    } catch {
      failures.push(`Missing license text for ${component.name}: packages/avogadro3d-adapter/vendor/licenses/${component.license}`);
    }
    if (!text.trim()) failures.push(`Empty license text for ${component.name}: packages/avogadro3d-adapter/vendor/licenses/${component.license}`);
    const heading = `Avogadro 3D module: ${component.name}`;
    if (!notice.split("\n").includes(heading)) failures.push(`NOTICE is missing heading: ${heading}`);
  }

  for (const [name, source] of [["CMakeLists.txt", cmake], ["engine3d-module.yml", workflow]]) {
    if (matchesForbiddenPattern(source, /gemmi/i)) failures.push(`${name} must not name gemmi.`);
  }

  if (failures.length > 0) {
    console.error(failures.join("\n"));
    process.exit(1);
  }

  console.log("avogadro3d module audit passed");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) audit();
