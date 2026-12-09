import { z } from "zod";

export const routingScopeSchema = z.enum(["harness", "all"]);
export type RoutingScope = z.infer<typeof routingScopeSchema>;
