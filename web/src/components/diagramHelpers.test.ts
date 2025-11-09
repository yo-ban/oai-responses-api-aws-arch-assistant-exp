// web/src/components/diagramHelpers.test.ts
// Exercises the XML helper utilities to ensure the canvas only persists well-formed Drawio payloads.
import { describe, expect, it } from 'vitest';
import { looksLikeXml, normaliseXml, prepareXmlForPersist } from './diagramHelpers.js';

describe('diagramHelpers', () => {
  it('normalises XML by trimming whitespace', () => {
    expect(normaliseXml('  <mxGraphModel />  ')).toBe('<mxGraphModel />');
  });

  it('returns empty string when XML is missing', () => {
    expect(normaliseXml(null)).toBe('');
    expect(normaliseXml(undefined)).toBe('');
    expect(normaliseXml('   ')).toBe('');
  });

  it('detects likely XML strings', () => {
    expect(looksLikeXml('<mxGraphModel />')).toBe(true);
    expect(looksLikeXml('   <diagram />')).toBe(true);
    expect(looksLikeXml('diagram')).toBe(false);
  });

  it('accepts new XML that differs from the current snapshot', () => {
    const current = '<mxGraphModel><diagram /></mxGraphModel>';
    const candidate = '\n<mxGraphModel><diagram id="1" /></mxGraphModel>\n';
    expect(prepareXmlForPersist(current, candidate)).toBe('<mxGraphModel><diagram id="1" /></mxGraphModel>');
  });

  it('rejects identical XML payloads to avoid redundant updates', () => {
    const current = '<mxGraphModel><diagram id="1" /></mxGraphModel>';
    expect(prepareXmlForPersist(current, current)).toBeNull();
  });

  it('rejects non-XML payloads to guard against malformed events', () => {
    expect(prepareXmlForPersist('', 'not xml')).toBeNull();
    expect(prepareXmlForPersist('', 'data:image/png;base64,abc')).toBeNull();
  });
});
