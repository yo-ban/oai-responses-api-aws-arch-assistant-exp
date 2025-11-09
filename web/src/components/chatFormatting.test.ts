// web/src/components/chatFormatting.test.ts
// Validates that chat formatting helpers preserve user-authored newlines for rendering.
import { describe, expect, it } from 'vitest';
import { splitMessageLines } from './chatFormatting.js';

describe('splitMessageLines', () => {
  it('keeps single-line content intact', () => {
    expect(splitMessageLines('hello architecture')).toEqual(['hello architecture']);
  });

  it('splits on standard newlines', () => {
    expect(splitMessageLines('line a\nline b')).toEqual(['line a', 'line b']);
  });

  it('splits on Windows style newlines', () => {
    expect(splitMessageLines('line a\r\nline b')).toEqual(['line a', 'line b']);
  });

  it('retains trailing newline as empty string', () => {
    expect(splitMessageLines('line a\n')).toEqual(['line a', '']);
  });

  it('keeps consecutive blank lines as empty segments', () => {
    expect(splitMessageLines('line a\n\nline b')).toEqual(['line a', '', 'line b']);
  });

  it('returns an empty segment for empty content', () => {
    expect(splitMessageLines('')).toEqual(['']);
  });
});
