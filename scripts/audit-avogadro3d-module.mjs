import { readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export function activeSource(source) {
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
      const bracket = source.slice(index + 1).match(/^\[=*\[/)?.[0];
      if (bracket) {
        const equals = bracket.slice(1, -1);
        const closing = `]${equals}]`;
        const closingAt = source.indexOf(closing, index + bracket.length + 1);
        const end = closingAt === -1 ? source.length : closingAt + closing.length;
        for (let commentIndex = index; commentIndex < end; commentIndex += 1) {
          if (source[commentIndex] === "\n" || source[commentIndex] === "\r") code += source[commentIndex];
        }
        index = end - 1;
      } else {
        while (index + 1 < source.length && source[index + 1] !== "\n" && source[index + 1] !== "\r") index += 1;
      }
    } else {
      code += character;
    }
  }

  return code;
}

export function matchesForbiddenPattern(source, pattern) {
  return pattern.test(activeSource(source));
}

function enabledCmakeOption(name) {
  return new RegExp(`(?:\\b|(?<=-D))${name}(?::[A-Z]+)?\\s*(?:=|\\s)\\s*["']?ON\\b`, "i");
}

const requiredCmakeSnippets = [
  "EIGEN_MPL2_ONLY",
  "CHEMDRAFT_AVOGADRO3D_USE_AVOGADRO_CALC=1",
  "CHEMDRAFT_AVOGADRO3D_AVOGADRO_COMMIT",
  "-fwasm-exceptions",
  "-sDYNAMIC_EXECUTION=0",
  "-sEMBIND_AOT=1",
  "-sFILESYSTEM=0",
  "Avogadro::Core",
  "Avogadro::Calc"
];

// These checks keep the module headless and locally loadable: no Qt/OpenGL/Python/OpenBabel or GPL
// plugins; no dynamic string execution (Embind otherwise throws EvalError under a no-eval CSP); no
// network/socket runtime; no filesystem except the explicit FILESYSTEM=0; and no pthreads, shared
// memory, atomics, or WASM workers that would require SharedArrayBuffer/cross-origin isolation.
const forbiddenCmakePatterns = [
  /-pthread\b/i,
  /-s[A-Z0-9_]*(?:PTHREAD|SHARED_MEMORY|SHAREDARRAYBUFFER|ATOMICS|WASM_WORKERS?)[A-Z0-9_]*\b/i,
  /-s(?:WEBSOCKETS|SOCKET[A-Z0-9_]*|PROXY_POSIX_SOCKETS|FETCH)\b/i,
  /-sFILESYSTEM(?!\s*=\s*0(?=\s|["')]|$))/i,
  /OpenBabel/i,
  enabledCmakeOption("USE_QT"),
  enabledCmakeOption("USE_OPENGL"),
  enabledCmakeOption("USE_PYTHON"),
  enabledCmakeOption("GPL_PLUGINS")
];

export function auditCmake(cmake) {
  const active = activeSource(cmake);
  const failures = [];
  for (const snippet of requiredCmakeSnippets) {
    if (!active.includes(snippet)) failures.push(`Missing active module CMake guard: ${snippet}`);
  }
  for (const pattern of forbiddenCmakePatterns) {
    if (pattern.test(active)) failures.push(`Forbidden active module CMake pattern matched: ${pattern}`);
  }
  return failures;
}

const emscriptenWasmLoaderNetworkSnippets = [
  [
    "worker readBinary",
    'readBinary=url=>{var xhr=new XMLHttpRequest;xhr.open("GET",url,false);xhr.responseType="arraybuffer";xhr.send(null);return new Uint8Array(xhr.response)}'
  ],
  [
    "readAsync",
    'readAsync=async url=>{var response=await fetch(url,{credentials:"same-origin"});if(response.ok){return response.arrayBuffer()}throw new Error(response.status+" : "+response.url)}'
  ],
  ["instantiateStreaming fetch", 'var response=fetch(binaryFile,{credentials:"same-origin"});']
];

const emscriptenWasmLoaderControlSnippets = [
  ["findWasmBinary", 'function findWasmBinary(){return locateFile("avogadro3d.wasm")}'],
  [
    "getBinarySync",
    'function getBinarySync(file){if(file==wasmBinaryFile&&wasmBinary){return new Uint8Array(wasmBinary)}if(readBinary){return readBinary(file)}throw"both async and sync fetching of the wasm failed"}'
  ],
  [
    "getWasmBinary",
    'async function getWasmBinary(binaryFile){if(!wasmBinary){try{var response=await readAsync(binaryFile);return new Uint8Array(response)}catch{}}return getBinarySync(binaryFile)}'
  ]
];

export function auditGlue(glue) {
  const failures = [];
  let remainingGlue = glue;

  // Emscripten needs these three standard operations to load its companion wasm in web and worker
  // environments. The fixed finder and call chains tie them to wasmBinaryFile for avogadro3d.wasm,
  // and both fetch forms withhold credentials cross-origin. Remove only those exact snippets, then
  // reject every other network or dynamic-code path, including a changed loader or extra call site.
  for (const [name, snippet] of [...emscriptenWasmLoaderNetworkSnippets, ...emscriptenWasmLoaderControlSnippets]) {
    const occurrences = glue.split(snippet).length - 1;
    if (occurrences !== 1) {
      failures.push(`Vendored avogadro3d.js must contain exactly one pinned Emscripten ${name} snippet; found ${occurrences}.`);
    } else {
      remainingGlue = remainingGlue.replace(snippet, "");
    }
  }

  const locateFileLiterals = glue.match(/\blocateFile\(\s*(?:"[^"]*"|'[^']*')\s*\)/g) ?? [];
  if (locateFileLiterals.length !== 1 || locateFileLiterals[0] !== 'locateFile("avogadro3d.wasm")') {
    failures.push('Vendored avogadro3d.js must have locateFile("avogadro3d.wasm") as its only locateFile literal.');
  }

  for (const [pattern, name, owner] of [
    [/\breadAsync\s*\(/, "readAsync(", "getWasmBinary"],
    [/\breadBinary\s*\(/, "readBinary(", "getBinarySync"]
  ]) {
    if (pattern.test(remainingGlue)) {
      failures.push(`Vendored avogadro3d.js contains ${name} outside its definition or ${owner}.`);
    }
  }

  for (const [pattern, name] of [
    [/\bnew\s+Function\b/, "new Function"],
    [/\beval\s*\(/, "eval("]
  ]) {
    if (pattern.test(remainingGlue)) {
      failures.push(`Vendored avogadro3d.js contains ${name}; rebuild with -sDYNAMIC_EXECUTION=0 and -sEMBIND_AOT=1 so loading cannot throw EvalError when string code generation is disabled.`);
    }
  }
  for (const [pattern, name] of [
    [/\bfetch\s*\(/, "fetch("],
    [/\bXMLHttpRequest\b/, "XMLHttpRequest"],
    [/\bWebSocket\b/, "WebSocket"],
    [/\bimportScripts\s*\(/, "importScripts("]
  ]) {
    if (pattern.test(remainingGlue)) {
      failures.push(`Vendored avogadro3d.js contains forbidden network bootstrap: ${name}.`);
    }
  }
  return failures;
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
  const glue = readText(join(adapterRoot, "vendor", "avogadro3d.js"));
  const pins = readText(join(adapterRoot, "src", "pins.ts"));
  const buildDoc = readText(join(adapterRoot, "vendor", "BUILD.md"));
  const linkMap = readText(join(adapterRoot, "vendor", "link-map.txt"));
  const notice = readText(join(repoRoot, "NOTICE"));

  failures.push(...auditCmake(cmake));
  failures.push(...auditGlue(glue));

  const activeWorkflow = activeSource(workflow);
  for (const snippet of ["-DUSE_QT=OFF", "-DUSE_OPENGL=OFF", "-DUSE_PYTHON=OFF", "-fwasm-exceptions", "EIGEN_MPL2_ONLY"]) {
    if (!activeWorkflow.includes(snippet)) failures.push(`Missing active wasm-build guard: ${snippet}`);
  }
  if (/-pthread\b/i.test(activeWorkflow)) failures.push("The wasm-build workflow must not enable -pthread.");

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
