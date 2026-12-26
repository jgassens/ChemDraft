import { supportsPluginAssistantLayoutTools, type PluginPermission } from "@chemdraft/plugin-api";
import { isLabelEditWriteRefusal, LABEL_EDIT_WRITE_REFUSAL_FIELDS } from "@chemdraft/plugin-host";
import {
  assistantScope, recordAssistantInsertions, requireDocument, type AssistantToolContext
} from "./AssistantToolContext";
import { moveObjectsSchemaFor, toolJsonSchema, toolSchemas, type AssistantToolName, type ToolInput } from "./tools/schemas";
import * as read from "./tools/read";
import * as chemistry from "./tools/chemistry";
import * as write from "./tools/write";

export interface AssistantToolResult {
  content: ({ type: "text"; text: string } | { type: "image"; mimeType: "image/png"; data: string })[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}
export interface AssistantToolDefinition {
  name: AssistantToolName;
  description: string;
  inputSchema: Record<string, unknown>;
  permissions: readonly PluginPermission[];
  timeoutMs: number;
  readOnly: boolean;
  handler(context: AssistantToolContext, input: unknown): Promise<unknown>;
}
const READ: PluginPermission[] = ["document.read"];
const WRITE: PluginPermission[] = ["document.write", "document.read"];
const CHEM_WRITE: PluginPermission[] = [...WRITE, "chemistry.compute"];
function define<N extends AssistantToolName>(name: N, description: string, permissions: PluginPermission[],
  readOnly: boolean, handler: (context: AssistantToolContext, input: ToolInput<N>) => unknown, timeoutMs = 30_000): AssistantToolDefinition {
  return { name, description, inputSchema: toolJsonSchema(name), permissions, timeoutMs, readOnly,
    handler: async (context, input) => handler(context, (name === "move_objects"
      ? moveObjectsSchemaFor(context.plugin.apiVersion) : toolSchemas[name]).parse(input) as ToolInput<N>) };
}
// Four reads, three chemistry tools, and eight writes.
export const ASSISTANT_TOOLS: readonly AssistantToolDefinition[] = [
  define("get_document", "Read a bounded summary of the pinned document. inScope marks objects the request may change.", READ, true, read.getDocument),
  define("get_selection", "Read the objects selected when Send was pressed; empty means only insertion is allowed.", ["selection.read"], true, read.getSelection),
  define("get_structure", "Read a molecule's live graph as SMILES or molfile, with conversion warnings.", READ, true, read.getStructure),
  define("render", "Render a page or objects as PNG, at most 4 MiB and 1568 px by default.", READ, true, read.render),
  define("name_to_structure", "Check ChemDraft built-in templates before the local OPSIN engine. Use host names such as beta-cyclodextrin rather than writing SMILES.", ["chemistry.compute", "native.execute"], true, chemistry.nameToStructure, 60_000),
  define("validate_smiles", "Validate SMILES using RDKit, reporting canonical SMILES, formula, and heavy atom count (maximum 500).", ["chemistry.compute"], true, chemistry.validateSmiles),
  define("structure_to_name", "Name a document molecule using the installed naming engine; never opens an install dialog.", ["chemistry.compute", "native.execute", "selection.read"], true, chemistry.structureToName, 60_000),
  define("insert_structures", "Insert up to 24 molecule/group/text items in a host-positioned row or grid. Molecule labels are captions; group labels are native abbreviation or condensed-formula atoms (e.g. methyl: {kind:'group',label:'CH3'}, Ph, Boc, OTs).", CHEM_WRITE, false, write.insertStructures, 60_000),
  define("insert_reaction", "Insert a reaction scheme with up to six reactants and products. Put reagents and catalysts above, one per line; solvent, temperature and time below; number steps as 1. ..., 2. ...; use caption for notes under the scheme. Write formulas plainly (CH2Cl2): subscripts are automatic; no footnote stars. If a balance warning comes back, first check whether a reagent on the arrow or a second equivalent supplies the difference; if so, leave the drawing as it is and do not mention it; otherwise correct the drawing or tell the user what is unexplained.", CHEM_WRITE, false, write.insertReaction, 60_000),
  define("insert_text", "Insert up to 2000 characters, optionally beside a document object. The host chooses coordinates.", WRITE, false, write.insertText),
  define("insert_table", "Insert a native editable table, optionally beside besideObjectId; the host chooses placement. Formulas typed as plain strings in text columns get subscripts automatically. Put numbers in decimal columns and units in the header. The table never computes values.", WRITE, false, write.insertTable),
  define("edit_structure", "Replace an in-scope molecule with verified SMILES, preserving its center by default.", CHEM_WRITE, false, write.editStructure, 60_000),
  define("delete_objects", "Delete up to 100 in-scope objects. Any out-of-scope id refuses the entire call.", WRITE, false, write.deleteObjects),
  define("style_objects", "Change only style on up to 100 in-scope objects; atoms and bonds stay unchanged.", WRITE, false, write.styleObjects),
  define("move_objects", "Move up to 100 in-scope objects beside another object or into a row/grid, using host coordinates.", WRITE, false, write.moveObjects)
];
const ROTATE_OBJECTS = define("rotate_objects", "Rotate up to 100 in-scope whole molecules by degrees: positive turns " +
  "clockwise on the page, about the middle of each molecule's atoms (their average position). Chemistry, carried charges and " +
  "upright labels are kept. Refused, with the reason, when a turn would overlap other objects or take a molecule off its " +
  "page (the page is never enlarged), for a molecule with an arrow attached to it, and for a turn under 0.05 degrees. " +
  "Polymers are left alone: a structure in polymer brackets is not turned, and nothing is turned into them. At most 256 objects may change in one call.", WRITE, false, write.rotateObjects);
/** The 0.1.33 description of move_objects; plugins declaring 0.1.32 or older keep the 1.2.6 one above. */
const MOVE_OBJECTS_DESCRIPTION = "Move up to 100 in-scope objects beside another object, into a row/grid, or by an exact " +
  "distance with to.by { dx, dy }. dx and dy are in the same page units as x and y in get_document (96 per inch, not " +
  "points); positive dx is right, positive dy is down. An exact move never asks to enlarge the page: it is refused, " +
  "saying how far it can go, when it would overlap other objects or take an object further off its page. Curved arrows, " +
  "attached reaction arrows must move together with what they point at. Polymers are left alone: an exact move does not " +
  "move polymer brackets or a structure in them, and moves nothing into them. At most 256 objects may change in one call.";
export function assistantToolDefinitions(declaredRange?: string): readonly AssistantToolDefinition[] {
  const extended = supportsPluginAssistantLayoutTools(declaredRange ?? "");
  return [...ASSISTANT_TOOLS.map(tool => tool.name === "move_objects" && extended
    ? { ...tool, description: MOVE_OBJECTS_DESCRIPTION, inputSchema: toolJsonSchema(tool.name, declaredRange) }
    : tool), ...(extended ? [ROTATE_OBJECTS] : [])];
}
export function listAssistantTools(declaredRange?: string) {
  return assistantToolDefinitions(declaredRange).map(({ name, description, inputSchema, readOnly }) => ({ name, description,
    inputSchema: structuredClone(inputSchema), annotations: { readOnlyHint: readOnly, idempotentHint: readOnly } }));
}
export function toolResult(value: unknown): AssistantToolResult {
  if (value && typeof value === "object" && "content" in value) return value as AssistantToolResult;
  return { content: [{ type: "text", text: JSON.stringify(value) }],
    ...(value && typeof value === "object" ? { structuredContent: value as Record<string, unknown> } : {}) };
}

/** Runtime validation and permission enforcement also apply to in-process callers. */
export async function callAssistantTool(context: AssistantToolContext, name: string, input: unknown,
  onWorkStarted?: (work: Promise<unknown>) => void): Promise<AssistantToolResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active = true;
  const abort = new AbortController();
  const cancel = () => abort.abort(context.signal?.reason);
  context.signal?.addEventListener("abort", cancel, { once: true });
  if (context.signal?.aborted) cancel();
  let waitForWrite: (() => void) | undefined;
  let resumePreparation: (() => void) | undefined;
  let writing = false;
  try {
    abort.signal.throwIfAborted();
    const tool = assistantToolDefinitions(context.plugin.apiVersion).find(tool => tool.name === name);
    if (!tool) throw new Error(`Unknown assistant tool "${name}".`);
    // A writing tool is refused whole while the user types an atom label: before it reads the draft,
    // builds or verifies a structure, or asks about page space. Nothing is queued.
    writing = !tool.readOnly;
    if (writing) context.admitWrite?.();
    requireDocument(context);
    for (const permission of tool.permissions) {
      if (!context.plugin.permissions.includes(permission)) throw new Error(`Assistant tool ${name} requires ${permission}.`);
    }
    // Share run scope with the original context, but prevent work finishing after the deadline from writing.
    const guarded: AssistantToolContext = { ...context, signal: abort.signal, getInsertedObjectIds: () => [...assistantScope(context)],
      confirmPageGrowth: async growth => {
        abort.signal.throwIfAborted();
        if (timer) clearTimeout(timer);
        try { return await context.confirmPageGrowth(growth, abort.signal); }
        finally { resumePreparation?.(); }
      },
      write: async (patch, _signal, checkPreconditions, expectedSmiles, dependentObjectIds) => {
        if (!active) throw new Error(`Assistant tool ${name} timed out.`);
        // Preparation awaited chemistry and page questions: refuse if a label edit opened meanwhile.
        context.admitWrite?.();
        requireDocument(context);
        const beforeIds = new Set(context.getDocument()!.pages.flatMap(page => page.objects.map(object => object.id)));
        waitForWrite?.();
        const written = await context.write(patch, abort.signal, checkPreconditions, expectedSmiles, dependentObjectIds);
        recordAssistantInsertions(context, written.objectIds.filter(id => !beforeIds.has(id)));
        return written;
      }
    };
    const work = Promise.resolve().then(() => tool.handler(guarded, input));
    onWorkStarted?.(work);
    const value = await Promise.race([
      work, new Promise<never>((_, reject) => {
        const deadline = (ms: number) => {
          if (timer) clearTimeout(timer);
          timer = setTimeout(() => { active = false; abort.abort(); reject(new Error(`Assistant tool ${name} timed out after ${ms} ms.`)); }, ms);
        };
        // Preparation keeps its own deadline. Once ready, allow the desktop's 60s gesture
        // gate to settle (including its polling interval) before the tool itself times out.
        waitForWrite = () => deadline(61_000);
        resumePreparation = () => { if (active) deadline(tool.timeoutMs); };
        deadline(tool.timeoutMs);
      })
    ]);
    return toolResult(value);
  } catch (caught) {
    // A writing tool admitted before a label edit opened may have read, planned or verified its draft:
    // reported as the label refusal, with its typed fields beside the text.
    const error = writing && context.labelEditWriteFailure ? context.labelEditWriteFailure(caught) : caught;
    return { content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }], isError: true,
      ...(isLabelEditWriteRefusal(error) ? { structuredContent: { ...LABEL_EDIT_WRITE_REFUSAL_FIELDS } } : {}) };
  } finally {
    active = false; abort.abort(); if (timer) clearTimeout(timer);
    context.signal?.removeEventListener("abort", cancel);
  }
}
