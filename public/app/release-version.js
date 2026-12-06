import { api } from "./api.js";

export const releaseLabel = api("/api/health").then(({ version }) => `v${version}`);
