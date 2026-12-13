import { api } from "./api.js";

// Deferred a task: this module sits in an import cycle with api.js, which is not finished evaluating yet when this runs.
export const releaseLabel = new Promise((resolve) => setTimeout(resolve)).then(() => api("/api/health")).then(({ version }) => `v${version}`);
