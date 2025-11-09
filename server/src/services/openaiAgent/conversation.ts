// server/src/services/openaiAgent/conversation.ts
// Utility helpers for assembling conversation history for the Responses API.
import type { AssistantText } from '@openarch/schema';
import type { ResponseInputItem, ResponseOutputMessage } from 'openai/resources/responses/responses';

export type ConversationInput = ResponseInputItem[];

/**
 * Converts stored chat history into the array shape expected by the Responses API.
 *
 * @param history - Session transcript containing user and assistant turns.
 * @param mode - Selection strategy; `latest` keeps only the most recent user turn.
 * @returns Array of message objects ready to be sent to the Responses API.
 */
export const buildConversationInput = (
  history: AssistantText[],
  mode: 'full' | 'latest'
): ConversationInput => {
  const sourceEntries = (() => {
    if (mode === 'latest') {
      const lastUser = [...history].reverse().find((entry) => entry.role === 'user');
      // Latest mode keeps only the most recent user turn to minimise token churn for stored conversations
      return lastUser ? [lastUser] : [];
    }
    return history;
  })();

  return sourceEntries
    .filter((entry) => entry.role === 'user' || entry.role === 'assistant')
    .map<ResponseInputItem>((entry) => ({
      role: entry.role as 'user' | 'assistant',
      content: entry.content,
      type: 'message'
    }));
};

/**
 * Extracts plain text from a streamed assistant message, joining multiple segments when present.
 *
 * @param message - Output message emitted by the Responses API during streaming.
 * @returns Combined assistant text trimmed of trailing whitespace.
 */
export const extractTextFromMessage = (message: ResponseOutputMessage): string => {
  const parts = message.content
    .filter((content) => content.type === 'output_text')
    .map((content) => content.text);
  // The API may emit multiple text segments for a single assistant message; join them with newlines
  return parts.join('\n').trim();
};

/**
 * Wraps assistant text into a message entry so it can be replayed during subsequent requests.
 *
 * @param text - Assistant content to convert into a message item.
 * @returns Responses API message entry representing an assistant turn.
 */
export const asAssistantInputMessage = (text: string): ResponseInputItem => ({
  role: 'assistant',
  content: text,
  type: 'message'
});
