// web/src/components/chatFormatting.ts
// Provides helpers for rendering chat message content with preserved whitespace.

/**
 * Splits assistant/user content into newline-preserving segments for rendering.
 *
 * @param content - Raw text content from a chat message.
 * @returns Array of lines maintaining blank-line spacing.
 */
export const splitMessageLines = (content: string): string[] => {
  if (!content) {
    return [''];
  }
  const normalised = content.replace(/\r\n/g, '\n');
  return normalised.split(/\n/);
};
