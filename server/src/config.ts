// server/src/config.ts
// Centralizes runtime configuration for the OpenAI arch assistant server to keep env handling deterministic.
import { dirname, resolve } from 'node:path';
import { mkdirSync } from 'node:fs';

/**
 * Ensures required environment variables are present before bootstrapping the server.
 *
 * @param value - Raw environment variable value.
 * @param name - Variable name for error reporting.
 * @returns The non-empty environment value.
 * @throws When the value is absent or empty.
 */
const required = (value: string | undefined, name: string): string => {
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
};

export type ReasoningEffort = 'low' | 'medium' | 'high';

export type OpenAIConfig = {
  apiKey: string;
  model: string;
  temperature?: number;
  maxOutputTokens: number;
  reasoningEffort: ReasoningEffort;
  storeResponses: boolean;
  supportsTemperature: boolean;
};

export type UiConfig = {
  model: string;
  temperature?: number;
  maxOutputTokens: number;
  reasoningEffort: ReasoningEffort;
  storeResponses: boolean;
  temperatureSupported: boolean;
};

export type AppConfig = {
  port: number;
  openai: OpenAIConfig;
  logger: {
    level: string;
    file: string;
  };
};

/**
 * Determines whether the selected model is a reasoning-series variant that lacks temperature control.
 *
 * @param model - Model identifier configured for the agent.
 * @returns True when the model belongs to the reasoning family.
 */
const isReasoningModel = (model: string) => /^(o\d|o-|gpt-5)/i.test(model);

/**
 * Reads environment variables and produces a fully typed server configuration object.
 *
 * @returns Application configuration merged from environment defaults and derived flags.
 */
export const loadConfig = (): AppConfig => {
  const port = Number.parseInt(process.env.PORT ?? '3100', 10);
  const model = process.env.OPENAI_MODEL ?? 'o4-mini';
  const supportsTemperature = !isReasoningModel(model);
  const defaultTemperature = 0.2;
  const temperatureCandidate = process.env.OPENAI_TEMPERATURE;
  const parsedTemperature = temperatureCandidate ? Number.parseFloat(temperatureCandidate) : defaultTemperature;
  const safeTemperature = Number.isFinite(parsedTemperature) ? parsedTemperature : defaultTemperature;
  const temperature = supportsTemperature ? safeTemperature : undefined;
  if (!supportsTemperature && temperatureCandidate) {
    // Reasoning models reject temperature; warn early so operators know the knob is ineffective
    console.warn(
      `Model ${model} does not support temperature; ignoring OPENAI_TEMPERATURE=${temperatureCandidate}.`
    );
  }
  const maxOutputTokens = Number.parseInt(process.env.OPENAI_MAX_OUTPUT_TOKENS ?? '2000', 10);
  const reasoningEffortEnv = (process.env.OPENAI_REASONING_EFFORT ?? 'medium').toLowerCase();
  const reasoningEffort: ReasoningEffort = ['low', 'medium', 'high'].includes(reasoningEffortEnv)
    ? (reasoningEffortEnv as ReasoningEffort)
    : 'medium';
  const storeResponses = (process.env.OPENAI_STORE_RESPONSES ?? 'false').toLowerCase() === 'true';
  const loggerLevel = process.env.SERVER_LOG_LEVEL ?? 'info';
  const loggerFileRelative = process.env.SERVER_LOG_PATH ?? 'logs/server.log';
  const loggerFile = resolve(process.cwd(), loggerFileRelative);
  // Ensure the log directory exists before Fastify attempts to write structured logs
  mkdirSync(dirname(loggerFile), { recursive: true });

  return {
    port,
    openai: {
      apiKey: required(process.env.OPENAI_API_KEY, 'OPENAI_API_KEY'),
      model,
      temperature,
      maxOutputTokens,
      reasoningEffort,
      storeResponses,
      supportsTemperature
    },
    logger: {
      level: loggerLevel,
      file: loggerFile
    }
  };
};

/**
 * Derives the subset of configuration required by the frontend for status display.
 *
 * @param config - Full application configuration loaded on the server.
 * @returns Simplified UI configuration exposed to clients.
 */
export const toUiConfig = (config: AppConfig): UiConfig => ({
  model: config.openai.model,
  temperature: config.openai.supportsTemperature ? config.openai.temperature : undefined,
  maxOutputTokens: config.openai.maxOutputTokens,
  reasoningEffort: config.openai.reasoningEffort,
  storeResponses: config.openai.storeResponses,
  temperatureSupported: config.openai.supportsTemperature
});
