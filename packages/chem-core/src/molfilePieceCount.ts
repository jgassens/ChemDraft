/**
 * How many separate pieces a molfile's connection table holds: atoms joined by its bonds, a hydrogen
 * bond record (V3000 type 10) joining nothing. Undefined when the text is no molfile or cannot be
 * read. It reads only the atom list and the bond endpoints, never anything else in the source.
 */
export function molfilePieceCount(text: string): number | undefined {
  const lines = text.split(/\r?\n/);
  const header = lines[3] ?? "";
  if (/V3000\s*$/.test(header) || lines.some(line => /^M {2}V30 BEGIN CTAB\s*$/.test(line))) return v3000PieceCount(lines);
  return /V2000\s*$/.test(header) ? v2000PieceCount(lines) : undefined;
}

function pieces(atomIds: readonly string[], bonds: readonly (readonly [string, string])[]): number | undefined {
  const parent = new Map(atomIds.map(id => [id, id]));
  const root = (id: string): string => {
    let at = id;
    while (parent.get(at) !== at) at = parent.get(at)!;
    return at;
  };
  for (const [a, b] of bonds) {
    if (!parent.has(a) || !parent.has(b)) return undefined;
    parent.set(root(a), root(b));
  }
  return new Set(atomIds.map(root)).size;
}

function v2000PieceCount(lines: readonly string[]): number | undefined {
  const atomCount = Number(lines[3]!.slice(0, 3)), bondCount = Number(lines[3]!.slice(3, 6));
  if (!Number.isInteger(atomCount) || !Number.isInteger(bondCount)) return undefined;
  const bonds = lines.slice(4 + atomCount, 4 + atomCount + bondCount)
    .map((line): [string, string] => [String(Number(line.slice(0, 3))), String(Number(line.slice(3, 6)))]);
  return pieces(Array.from({ length: atomCount }, (_, index) => String(index + 1)), bonds);
}

function v3000PieceCount(lines: readonly string[]): number | undefined {
  const records: string[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    if (!lines[index]!.startsWith("M  V30 ")) continue;
    let body = lines[index]!.slice(7);
    while (body.endsWith("-") && lines[index + 1]?.startsWith("M  V30 ")) {
      index += 1;
      body = body.slice(0, -1) + lines[index]!.slice(7);
    }
    records.push(body.trim());
  }
  const atoms: string[] = [];
  const bonds: [string, string][] = [];
  let section: "atom" | "bond" | undefined;
  for (const record of records) {
    if (/^BEGIN ATOM$/.test(record)) section = "atom";
    else if (/^BEGIN BOND$/.test(record)) section = "bond";
    else if (/^END (ATOM|BOND)$/.test(record)) section = undefined;
    else if (section === "atom") atoms.push(record.split(/\s+/)[0]!);
    else if (section === "bond") {
      const fields = record.split(/\s+/);
      if (fields.length >= 4 && fields[1] !== "10") bonds.push([fields[2]!, fields[3]!]);
    }
  }
  return atoms.length === 0 ? undefined : pieces(atoms, bonds);
}
