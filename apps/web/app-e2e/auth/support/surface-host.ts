export function hostOf(url: string, surface: string): string {
  const origin = new URL(url);

  origin.hostname = `${surface}.stack.localhost`;

  return origin.origin;
}
