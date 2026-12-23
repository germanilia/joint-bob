export function bundledMasterAvailable(): boolean;
export function openBundledMaster(packageRoot: string, url: string, dataDirectory: string): Promise<string>;
export function outdatedMaster(packageRoot: string, dataDirectory: string): Promise<{ pid: number; script: string; url?: string } | undefined>;
export function masterFree(master: { pid: number; script: string }): Promise<boolean>;
export function reopenOutdatedMaster(packageRoot: string, url: string, dataDirectory: string): Promise<string | undefined>;
