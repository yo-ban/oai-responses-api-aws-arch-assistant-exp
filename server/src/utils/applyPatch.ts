// server/src/utils/applyPatch.ts
// Parses and applies patches expressed in the GPT apply_patch format, closely
// mirroring the reference implementation in docs/apply_patch.py.

/** Custom error emitted when an apply_patch payload fails validation or context checks. */
export class ApplyPatchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ApplyPatchError';
  }
}

/** Internal error used while decoding patches before surfacing an ApplyPatchError. */
class DiffError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DiffError';
  }
}

/** Known markers that define the apply_patch envelope and chunk structure. */
const BEGIN_PATCH = '*** Begin Patch';
const END_PATCH = '*** End Patch';
const UPDATE_FILE_PREFIX = '*** Update File: ';
const DELETE_FILE_PREFIX = '*** Delete File: ';
const ADD_FILE_PREFIX = '*** Add File: ';
const MOVE_TO_PREFIX = '*** Move to: ';
const END_OF_FILE_MARKER = '*** End of File';
const HUNK_HEADER_PREFIX = '@@';

/** Normalises Windows line endings so patch comparisons behave consistently across platforms. */
const normaliseNewlines = (value: string): string => value.replace(/\r\n/g, '\n');

/** Represents a chunk of delete/insert operations inside an update block. */
export interface Chunk {
  origIndex: number;
  delLines: string[];
  insLines: string[];
}

/** Supported file-level operations. */
export enum ActionType {
  ADD = 'add',
  DELETE = 'delete',
  UPDATE = 'update'
}

/** Structured representation of a single file update. */
export interface PatchAction {
  type: ActionType;
  newFile?: string;
  chunks: Chunk[];
  movePath?: string | null;
}

/** Patch object keyed by file path. */
export interface Patch {
  actions: Record<string, PatchAction>;
}

/** Describes a change produced after applying a patch. */
export interface FileChange {
  type: ActionType;
  oldContent?: string;
  newContent?: string;
  movePath?: string | null;
}

/** Aggregated file changes resulting from a patch application. */
export interface Commit {
  changes: Record<string, FileChange>;
}

/**
 * Returns an empty patch scaffold used to accumulate file actions during parsing.
 *
 * @returns Fresh patch object with no recorded actions.
 */
const emptyPatch = (): Patch => ({ actions: {} });
/**
 * Returns an empty commit scaffold used to collect file-level changes after patch parsing.
 *
 * @returns Fresh commit object with no changes.
 */
const emptyCommit = (): Commit => ({ changes: {} });

/**
 * Parser that walks apply_patch text and produces structured PatchAction entries.
 * Mirrors OpenAI's python reference so diff fuzzing behaves identically across language ports.
 */
class Parser {
  private readonly currentFiles: Record<string, string>;
  private readonly lines: string[];
  private index: number;
  patch: Patch;
  fuzz: number;

  constructor(params: { currentFiles: Record<string, string>; lines: string[]; index?: number }) {
    this.currentFiles = params.currentFiles;
    this.lines = params.lines;
    this.index = params.index ?? 0;
    this.patch = emptyPatch();
    this.fuzz = 0;
  }

  /** Returns true when the parser has consumed all relevant lines for the current section. */
  private isDone(prefixes?: string[]): boolean {
    if (this.index >= this.lines.length) {
      return true;
    }
    if (prefixes && prefixes.some((prefix) => this.lines[this.index]?.startsWith(prefix))) {
      return true;
    }
    return false;
  }

  /** Reads the next line if it matches the expected prefix, advancing the internal cursor. */
  private readStr(prefix = '', returnEverything = false): string {
    if (this.index >= this.lines.length) {
      throw new DiffError('Unexpected end of patch while reading line.');
    }
    const line = this.lines[this.index];
    if (!line.startsWith(prefix)) {
      return '';
    }
    this.index += 1;
    return returnEverything ? line : line.slice(prefix.length);
  }

  /** Entry point for top-level parsing; iterates file blocks (update/delete/add) until the end marker. */
  parse(): void {
    while (!this.isDone([END_PATCH])) {
      const updatePath = this.readStr(UPDATE_FILE_PREFIX);
      if (updatePath) {
        if (this.patch.actions[updatePath]) {
          throw new DiffError(`Duplicate update for path: ${updatePath}`);
        }
        const moveTo = this.readStr(MOVE_TO_PREFIX);
        const existing = this.currentFiles[updatePath];
        if (existing === undefined) {
          throw new DiffError(`Cannot update missing file: ${updatePath}`);
        }
        const action = this.parseUpdateFile(existing);
        action.movePath = moveTo || undefined;
        this.patch.actions[updatePath] = action;
        continue;
      }

      const deletePath = this.readStr(DELETE_FILE_PREFIX);
      if (deletePath) {
        if (this.patch.actions[deletePath]) {
          throw new DiffError(`Duplicate delete for path: ${deletePath}`);
        }
        if (!(deletePath in this.currentFiles)) {
          throw new DiffError(`Cannot delete missing file: ${deletePath}`);
        }
        this.patch.actions[deletePath] = { type: ActionType.DELETE, chunks: [] };
        continue;
      }

      const addPath = this.readStr(ADD_FILE_PREFIX);
      if (addPath) {
        if (this.patch.actions[addPath]) {
          throw new DiffError(`Duplicate add for path: ${addPath}`);
        }
        const action = this.parseAddFile();
        this.patch.actions[addPath] = action;
        continue;
      }

      throw new DiffError(`Unexpected patch line: ${this.lines[this.index]}`);
    }

    if (this.index >= this.lines.length || this.lines[this.index] !== END_PATCH) {
      throw new DiffError('Patch missing terminating *** End Patch');
    }
    this.index += 1;
  }

  /** Parses an "*** Update File" block and produces chunk metadata aligned to the original file. */
  private parseUpdateFile(text: string): PatchAction {
    const action: PatchAction = {
      type: ActionType.UPDATE,
      chunks: []
    };

    const lines = text.split('\n');
    let index = 0;

    while (!this.isDone([END_PATCH, UPDATE_FILE_PREFIX, DELETE_FILE_PREFIX, ADD_FILE_PREFIX, END_OF_FILE_MARKER])) {
      const defStr = this.readStr('@@ ');
      let sectionStr = '';
      if (!defStr) {
        if (this.lines[this.index] === '@@') {
          sectionStr = this.lines[this.index];
          this.index += 1;
        }
      }
      if (!defStr && !sectionStr && index !== 0) {
        throw new DiffError(`Invalid line in patch: ${this.lines[this.index]}`);
      }
      if (defStr.trim()) {
        let found = false;
        if (!lines.slice(0, index).some((s) => s === defStr)) {
          for (let i = index; i < lines.length; i += 1) {
            if (lines[i] === defStr) {
              index = i + 1;
              found = true;
              break;
            }
          }
        }
        if (!found && !lines.slice(0, index).some((s) => s.trim() === defStr.trim())) {
          for (let i = index; i < lines.length; i += 1) {
            if (lines[i]?.trim() === defStr.trim()) {
              index = i + 1;
              this.fuzz += 1;
              found = true;
              break;
            }
          }
        }
      }

      const { context, chunks, nextIndex, eof } = peekNextSection(this.lines, this.index);
      const { index: newIndex, fuzz } = findContext(lines, context, index, eof);
      if (newIndex === -1) {
        const printed = context.join('\n');
        if (eof) {
          throw new DiffError(`Invalid EOF Context ${index}:\n${printed}`);
        }
        throw new DiffError(`Invalid Context ${index}:\n${printed}`);
      }
      this.fuzz += fuzz;
      for (const chunk of chunks) {
        action.chunks.push({
          origIndex: chunk.origIndex + newIndex,
          delLines: [...chunk.delLines],
          insLines: [...chunk.insLines]
        });
      }
      index = newIndex + context.length;
      this.index = nextIndex;
    }

    return action;
  }

  /** Collects the literal file contents for an "*** Add File" block. */
  private parseAddFile(): PatchAction {
    const lines: string[] = [];
    while (!this.isDone([END_PATCH, UPDATE_FILE_PREFIX, DELETE_FILE_PREFIX, ADD_FILE_PREFIX])) {
      const raw = this.readStr();
      if (!raw.startsWith('+')) {
        throw new DiffError(`Invalid add-file line: ${raw}`);
      }
      lines.push(raw.slice(1));
    }
    return {
      type: ActionType.ADD,
      newFile: lines.join('\n'),
      chunks: []
    };
  }
}

/**
 * Reads ahead to gather the context/chunk delta for the next patch section without mutating outer state.
 */
const peekNextSection = (
  lines: string[],
  start: number
): { context: string[]; chunks: Chunk[]; nextIndex: number; eof: boolean } => {
  const context: string[] = [];
  const chunks: Chunk[] = [];
  let delLines: string[] = [];
  let insLines: string[] = [];
  type PatchMode = 'keep' | 'delete' | 'add';
  let mode: PatchMode = 'keep';
  const origin = start;
  let index = start;
  let eof = false;

  const flushChunk = () => {
    if (delLines.length > 0 || insLines.length > 0) {
      chunks.push({
        origIndex: context.length - delLines.length,
        delLines,
        insLines
      });
      delLines = [];
      insLines = [];
    }
  };

  while (index < lines.length) {
    let line = lines[index];
    if (
      line.startsWith(HUNK_HEADER_PREFIX) ||
      line.startsWith(END_PATCH) ||
      line.startsWith(UPDATE_FILE_PREFIX) ||
      line.startsWith(DELETE_FILE_PREFIX) ||
      line.startsWith(ADD_FILE_PREFIX) ||
      line.startsWith(END_OF_FILE_MARKER)
    ) {
      if (line.startsWith(END_OF_FILE_MARKER)) {
        eof = true;
      }
      break;
    }
    if (line === '***') {
      break;
    }
    if (line.startsWith('***')) {
      throw new DiffError(`Invalid patch line: ${line}`);
    }

    index += 1;
    if (line === '') {
      line = ' ';
    }

    const prefix = line[0];
    const payload = line.slice(1);
    const lastMode: PatchMode = mode;

    if (prefix === '+') {
      mode = 'add';
      insLines.push(payload);
    } else if (prefix === '-') {
      mode = 'delete';
      delLines.push(payload);
      context.push(payload);
    } else if (prefix === ' ') {
      if (lastMode !== 'keep') {
        flushChunk();
      }
      mode = 'keep';
      context.push(payload);
    } else {
      throw new DiffError(`Invalid patch line: ${line}`);
    }
  }

  flushChunk();

  if (index < lines.length && lines[index] === END_OF_FILE_MARKER) {
    index += 1;
    eof = true;
  }

  if (index === origin) {
    throw new DiffError(`Nothing in this section - index=${index} line=${lines[index]}`);
  }

  return { context, chunks, nextIndex: index, eof };
};

/**
 * Attempts to align patch context with the original file, permitting trimmed matches to emulate python fuzz.
 */
const findContextCore = (
  lines: string[],
  context: string[],
  start: number
): { index: number; fuzz: number } => {
  if (context.length === 0) {
    return { index: start, fuzz: 0 };
  }

  for (let i = start; i + context.length <= lines.length; i += 1) {
    let match = true;
    for (let offset = 0; offset < context.length; offset += 1) {
      if (lines[i + offset] !== context[offset]) {
        match = false;
        break;
      }
    }
    if (match) {
      return { index: i, fuzz: 0 };
    }
  }

  for (let i = start; i + context.length <= lines.length; i += 1) {
    let match = true;
    for (let offset = 0; offset < context.length; offset += 1) {
      if (lines[i + offset]?.trimEnd() !== context[offset]?.trimEnd()) {
        match = false;
        break;
      }
    }
    if (match) {
      return { index: i, fuzz: 1 };
    }
  }

  for (let i = start; i + context.length <= lines.length; i += 1) {
    let match = true;
    for (let offset = 0; offset < context.length; offset += 1) {
      if (lines[i + offset]?.trim() !== context[offset]?.trim()) {
        match = false;
        break;
      }
    }
    if (match) {
      return { index: i, fuzz: 100 };
    }
  }

  return { index: -1, fuzz: 0 };
};

/** Wrapper that handles EOF matching semantics before delegating to core context matching. */
const findContext = (
  lines: string[],
  context: string[],
  start: number,
  eof: boolean
): { index: number; fuzz: number } => {
  if (eof) {
    const nearEnd = findContextCore(lines, context, Math.max(0, lines.length - context.length));
    if (nearEnd.index !== -1) {
      return nearEnd;
    }
    const fallback = findContextCore(lines, context, start);
    if (fallback.index !== -1) {
      return { index: fallback.index, fuzz: fallback.fuzz + 10000 };
    }
    return fallback;
  }

  return findContextCore(lines, context, start);
};

/** Converts apply_patch text plus original files into a structured Patch. */
export const textToPatch = (
  text: string,
  currentFiles: Record<string, string>
): { patch: Patch; fuzz: number } => {
  const normalised = normaliseNewlines(text).trim();
  const lines = normalised.split('\n');
  if (lines.length < 2 || !lines[0].startsWith(BEGIN_PATCH) || lines[lines.length - 1] !== END_PATCH) {
    throw new ApplyPatchError('Invalid patch text: missing begin/end markers.');
  }

  const parser = new Parser({ currentFiles, lines, index: 1 });
  try {
    parser.parse();
  } catch (error) {
    if (error instanceof DiffError) {
      throw new ApplyPatchError(error.message);
    }
    throw error;
  }

  return { patch: parser.patch, fuzz: parser.fuzz };
};

/** Scans an apply_patch string to determine which file paths are required. */
export const identifyFilesNeeded = (text: string): string[] => {
  const lines = normaliseNewlines(text).trim().split('\n');
  const paths = new Set<string>();
  for (const line of lines) {
    if (line.startsWith(UPDATE_FILE_PREFIX)) {
      paths.add(line.slice(UPDATE_FILE_PREFIX.length));
    }
    if (line.startsWith(DELETE_FILE_PREFIX)) {
      paths.add(line.slice(DELETE_FILE_PREFIX.length));
    }
  }
  return Array.from(paths);
};

/**
 * Verifies that a referenced file is present in the provided file map before applying a change.
 *
 * @param files - Map of current file contents keyed by path.
 * @param path - File path that must exist within the map.
 */
const ensureFileExists = (files: Record<string, string>, path: string) => {
  if (!(path in files)) {
    throw new DiffError(`Missing required file content for path: ${path}`);
  }
};

/** Reconstructs the new file contents for an update action. */
const getUpdatedFile = (text: string, action: PatchAction, path: string): string => {
  if (action.type !== ActionType.UPDATE) {
    throw new DiffError(`Patch action for ${path} is not an update.`);
  }
  const origLines = normaliseNewlines(text).split('\n');
  const destLines: string[] = [];
  let origIndex = 0;

  for (const chunk of action.chunks) {
    if (chunk.origIndex > origLines.length) {
      throw new DiffError(`Chunk start ${chunk.origIndex} exceeds file length for ${path}.`);
    }
    if (origIndex > chunk.origIndex) {
      throw new DiffError(`Chunk overlap detected in ${path}.`);
    }
    destLines.push(...origLines.slice(origIndex, chunk.origIndex));
    origIndex = chunk.origIndex + chunk.delLines.length;
    destLines.push(...chunk.insLines);
  }

  destLines.push(...origLines.slice(origIndex));
  return destLines.join('\n');
};

/** Converts a parsed Patch structure and original file map into a Commit payload. */
export const patchToCommit = (patch: Patch, currentFiles: Record<string, string>): Commit => {
  const commit = emptyCommit();

  for (const [path, action] of Object.entries(patch.actions)) {
    switch (action.type) {
      case ActionType.DELETE:
        ensureFileExists(currentFiles, path);
        commit.changes[path] = {
          type: ActionType.DELETE,
          oldContent: currentFiles[path]
        };
        break;
      case ActionType.ADD:
        commit.changes[path] = {
          type: ActionType.ADD,
          newContent: action.newFile ?? ''
        };
        break;
      case ActionType.UPDATE: {
        ensureFileExists(currentFiles, path);
        const newContent = getUpdatedFile(currentFiles[path], action, path);
        commit.changes[path] = {
          type: ActionType.UPDATE,
          oldContent: currentFiles[path],
          newContent,
          movePath: action.movePath ?? null
        };
        break;
      }
      default:
        throw new DiffError(`Unsupported patch action for path ${path}.`);
    }
  }

  return commit;
};

/** Applies a commit by invoking provided write/remove callbacks. */
export const applyCommit = (
  commit: Commit,
  ops: { write: (path: string, content: string) => void; remove: (path: string) => void }
): void => {
  for (const [path, change] of Object.entries(commit.changes)) {
    switch (change.type) {
      case ActionType.DELETE:
        ops.remove(path);
        break;
      case ActionType.ADD:
        ops.write(path, change.newContent ?? '');
        break;
      case ActionType.UPDATE: {
        const target = change.movePath ?? path;
        ops.write(target, change.newContent ?? '');
        if (change.movePath) {
          ops.remove(path);
        }
        break;
      }
      default:
        throw new DiffError(`Unsupported commit action for path ${path}.`);
    }
  }
};

/** High-level helper that mirrors process_patch from the Python reference. */
export const processPatch = (
  text: string,
  fsOps: {
    open: (path: string) => string;
    write: (path: string, content: string) => void;
    remove: (path: string) => void;
  }
): { commit: Commit; fuzz: number } => {
  if (!text.startsWith(BEGIN_PATCH)) {
    throw new ApplyPatchError('Patch must start with *** Begin Patch.');
  }
  const paths = identifyFilesNeeded(text);
  const currentFiles: Record<string, string> = {};
  for (const path of paths) {
    currentFiles[path] = fsOps.open(path);
  }
  const { patch, fuzz } = textToPatch(text, currentFiles);
  const commit = patchToCommit(patch, currentFiles);
  applyCommit(commit, { write: fsOps.write, remove: fsOps.remove });
  return { commit, fuzz };
};

/**
 * Convenience wrapper used by the agent to apply an apply_patch-formatted
 * update for a single file string.
 */
export const applyApplyPatch = (baseText: string, patchText: string): string => {
  const trimmed = patchText.trim();
  if (!trimmed.startsWith(BEGIN_PATCH)) {
    throw new ApplyPatchError('Patch must start with *** Begin Patch.');
  }

  const lines = normaliseNewlines(trimmed).split('\n');
  const updateLines = lines.filter((line) => line.startsWith(UPDATE_FILE_PREFIX));
  if (updateLines.length !== 1) {
    throw new ApplyPatchError('Single-file patch application requires exactly one *** Update File section.');
  }
  const path = updateLines[0].slice(UPDATE_FILE_PREFIX.length);
  const { patch } = textToPatch(trimmed, { [path]: baseText });
  const commit = patchToCommit(patch, { [path]: baseText });
  const change = commit.changes[path];
  if (!change || change.type !== ActionType.UPDATE || typeof change.newContent !== 'string') {
    throw new ApplyPatchError('Patch did not produce an updated version of the target file.');
  }
  return change.newContent;
};
