// web/src/components/diagramHelpers.ts
// Provides focused helpers for normalising and validating Drawio XML payloads before persisting them.

/**
 * Strips leading/trailing whitespace while tolerating undefined inputs.
 *
 * @param xml - Raw XML string from Draw.io callbacks.
 * @returns Trimmed XML or empty string when undefined/null.
 */
export const normaliseXml = (xml: string | undefined | null) => (xml ? xml.trim() : '');

/**
 * Basic heuristic to ensure Draw.io output still resembles XML.
 *
 * @param xml - Candidate XML string to assess.
 * @returns True when the string begins with an XML-like opening bracket.
 */
export const looksLikeXml = (xml: string) => xml.trimStart().startsWith('<');

/**
 * Rejects invalid XML candidates and avoids no-op updates before persisting.
 *
 * @param current - Previously committed XML content.
 * @param candidate - New XML emitted by Draw.io (possibly invalid).
 * @returns Sanitised XML or null when the update should be ignored.
 */
export const prepareXmlForPersist = (current: string, candidate: string | undefined | null) => {
  const next = normaliseXml(candidate);
  if (!next || !looksLikeXml(next) || next === current) {
    return null;
  }
  return next;
};
