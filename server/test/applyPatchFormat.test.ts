import { describe, expect, it } from 'vitest';
import {
  applyApplyPatch,
  identifyFilesNeeded,
  patchToCommit,
  processPatch,
  textToPatch,
  ActionType
} from '../src/utils/applyPatch.js';

describe('applyPatchFormat', () => {
  it('applies a single-file update patch', () => {
    const base = 'alpha\nbeta\n';
    const patch = `*** Begin Patch\n*** Update File: foo.txt\n@@\n-alpha\n+alpha-updated\n*** End Patch`;
    const result = applyApplyPatch(base, patch);
    expect(result).toBe('alpha-updated\nbeta\n');
  });

  it('parses multi-action patches and produces a commit', () => {
    const patch = `*** Begin Patch\n*** Update File: foo.txt\n@@\n-alpha\n+alpha-updated\n*** Delete File: remove.txt\n*** Add File: add.txt\n+new content\n*** End Patch`;
    const currentFiles = {
      'foo.txt': 'alpha\nbeta\n',
      'remove.txt': 'obsolete\n'
    };
    const { patch: parsed } = textToPatch(patch, currentFiles);
    const commit = patchToCommit(parsed, currentFiles);

    expect(commit.changes['foo.txt']).toMatchObject({ type: ActionType.UPDATE, newContent: 'alpha-updated\nbeta\n' });
    expect(commit.changes['remove.txt']).toMatchObject({ type: ActionType.DELETE });
    expect(commit.changes['add.txt']).toMatchObject({ type: ActionType.ADD, newContent: 'new content' });
  });

  it('processes apply_patch text against an in-memory filesystem', () => {
    const patch = `*** Begin Patch\n*** Update File: src/app.txt\n*** Move to: src/app-renamed.txt\n@@\n-line one\n+line one updated\n*** Add File: src/new.txt\n+start fresh\n*** End Patch`;

    const files: Record<string, string> = {
      'src/app.txt': 'line one\nline two\n'
    };

    const open = (path: string) => {
      if (!(path in files)) {
        throw new Error(`missing ${path}`);
      }
      return files[path];
    };

    const write = (path: string, content: string) => {
      files[path] = content;
    };

    const remove = (path: string) => {
      delete files[path];
    };

    const { commit } = processPatch(patch, { open, write, remove });

    expect(files['src/app-renamed.txt']).toBe('line one updated\nline two\n');
    expect(files['src/app.txt']).toBeUndefined();
    expect(files['src/new.txt']).toBe('start fresh');
    expect(commit.changes['src/app.txt']).toMatchObject({ type: ActionType.UPDATE, movePath: 'src/app-renamed.txt' });
  });

  it('identifies required files for load stage', () => {
    const patch = `*** Begin Patch\n*** Update File: foo.txt\n@@\n-alpha\n+alpha\n*** Delete File: bar.txt\n*** End Patch`;
    const needed = identifyFilesNeeded(patch);
    expect(needed.sort()).toEqual(['bar.txt', 'foo.txt']);
  });
});
