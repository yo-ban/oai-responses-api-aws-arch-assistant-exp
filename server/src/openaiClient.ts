// server/src/openaiClient.ts
// Produces a typed OpenAI client so the server can invoke the Responses API with shared configuration.
import OpenAI from 'openai';
import { AppConfig } from './config.js';

export type OpenAIClient = OpenAI;

/**
 * Instantiates the OpenAI SDK with the API key derived from server configuration.
 *
 * @param config - Application configuration containing OpenAI credentials.
 * @returns Configured OpenAI client ready for Responses API calls.
 */
export const createOpenAIClient = (config: AppConfig): OpenAIClient => {
  return new OpenAI({
    apiKey: config.openai.apiKey
  });
};
