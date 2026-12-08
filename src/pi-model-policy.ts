export function piModelAllowed(provider: string | undefined, id: string): boolean {
  return provider !== "anthropic" && provider !== "claude" && !/(?:^|[^a-z0-9])claude(?:$|[^a-z0-9])/i.test(id);
}
