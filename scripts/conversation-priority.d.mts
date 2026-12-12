export function belowTheApp(command: string, args: string[], options?: { platform?: NodeJS.Platform; exists?: (file: string) => boolean; nice?: number }): { command: string; args: string[] };
