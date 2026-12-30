import { z } from "zod";
import { value } from "../settings-store.js";
import { systemAgentSchema } from "../system-ai-config.js";
import { aidlcConfigSchema, aidlcMergePolicySchema, recommendedAidlcConfig } from "./schema.js";

const config = aidlcConfigSchema.shape;

/** What a new AI-DLC setup starts from, when the person changed it. */
export const aidlcDefaultsSchema = z.object({
  rolesPool: config.rolesPool,
  enabledScopes: config.enabledScopes,
  defaultDepth: config.defaultDepth,
  allowSkipPerConversation: config.allowSkipPerConversation,
  autoUpdate: z.boolean(),
  mergePolicy: aidlcMergePolicySchema,
}).strict();
export type AidlcDefaults = z.infer<typeof aidlcDefaultsSchema>;

/** Settings → AI-DLC. A null model is Full Auto; null defaults are the recommended ones. */
export const aidlcSettingsSchema = z.object({
  model: systemAgentSchema.pick({ harnessId: true, provider: true, modelId: true }).strict().nullable(),
  defaults: aidlcDefaultsSchema.nullable(),
}).strict();
export type AidlcSettings = z.infer<typeof aidlcSettingsSchema>;

export function aidlcSettings(): AidlcSettings {
  const stored = value("aidlc");
  return stored ? aidlcSettingsSchema.parse(JSON.parse(stored)) : { model: null, defaults: null };
}

export function recommendedDefaults(): AidlcDefaults {
  const { rolesPool, enabledScopes, defaultDepth, allowSkipPerConversation, upstream, mergePolicy } = recommendedAidlcConfig();
  return { rolesPool, enabledScopes, defaultDepth, allowSkipPerConversation, autoUpdate: upstream.autoUpdate, mergePolicy };
}
