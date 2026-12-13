import { z } from "zod";

export const preferredModelsSchema = z.array(z.object({
  provider: z.string().trim().min(1).max(100),
  modelId: z.string().trim().min(1).max(500),
  reasoning: z.enum(["default","off","minimal","low","medium","high","xhigh","max"]).optional(),
}).strict()).max(100);
export type PreferredModel = z.infer<typeof preferredModelsSchema>[number];

export function legacyModels(choices: Partial<Record<string,string>>): PreferredModel[] {
  return Object.entries(choices).flatMap(([provider, value]) => {
    if (!value) return [];
    const slash = value.indexOf("/");
    return [slash > 0 ? { provider: value.slice(0, slash), modelId: value.slice(slash + 1) } : { provider, modelId: value }];
  });
}
