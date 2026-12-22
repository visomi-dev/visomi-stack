export type Snapshot = {
  files: readonly string[];
  read: (path: string) => string | undefined;
};

export function readJson(snapshot: Snapshot, path: string): unknown {
  const source = snapshot.read(path);

  if (source === undefined) {
    throw new Error(`${path} is missing.`);
  }

  try {
    return JSON.parse(source);
  } catch {
    throw new Error(`${path} is invalid JSON.`);
  }
}
