import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { repoFile } from './model';
import { type FunctionRecord, type Range } from './model';

// Vite already declares this decoder. Resolve from Vite so pnpm strict linking works without a new dependency.
type Segment = [number] | [number, number, number, number, ...number[]];
type DecodedMap = {
  sources: (string | null)[];
  resolvedSources: (string | null)[];
  sourcesContent?: (string | null)[];
};
const require = createRequire(import.meta.url);
const { AnyMap, decodedMappings } = createRequire(require.resolve('vite'))('@jridgewell/trace-mapping') as {
  AnyMap: new (map: string, url: string) => DecodedMap;
  decodedMappings: (map: DecodedMap) => Segment[][];
};

export function lineStarts(text: string): number[] {
  return [0, ...Array.from(text.matchAll(/\r\n|[\n\r\u2028\u2029]/g), (match) => match.index + match[0].length)];
}

export function points(code: string, mapText: string, artifact: string) {
  const map = new AnyMap(mapText, pathToFileURL(artifact).href);
  const lines = lineStarts(code);
  const angular = repoFile(artifact)?.startsWith('dist/apps/web/app/');
  const sources = map.resolvedSources.map((source, index) => {
    if (!source?.startsWith('file:')) {
      return undefined;
    }

    // Angular's localized browser and SSR maps can retain paths relative to its build workspace.
    const origin = angular ? map.sources[index]?.replace(/^(?:\.\.?\/)+/, '') : undefined;
    const angularFile = origin && /^(?:apps|libs)\//.test(origin) ? origin : undefined;

    return { file: fileURLToPath(source), angularFile, content: map.sourcesContent?.[index] ?? undefined };
  });

  return decodedMappings(map).flatMap((segments, line) =>
    lines[line] === undefined
      ? []
      : segments.flatMap((segment) => {
          const [column, source, originalLine, originalColumn] = segment;

          if (source === undefined || originalLine === undefined || originalColumn === undefined) {
            return [];
          }

          const original = sources[source];

          return original
            ? [{ offset: lines[line] + column, ...original, line: originalLine, column: originalColumn }]
            : [];
        }),
  );
}

export type Point = ReturnType<typeof points>[number];

export function remap(
  mappings: Point[],
  functions: Range[][],
  lookup: (point: Point) => FunctionRecord | undefined,
): FunctionRecord[] {
  const ranges = functions.flatMap(([range]) => (range ? [range] : []));

  ranges.sort((a, b) => a.startOffset - b.startOffset || b.endOffset - a.endOffset);
  const active: Range[] = [];
  const hits = new Set<FunctionRecord>();
  let next = 0;

  for (const point of mappings) {
    while (next < ranges.length && ranges[next].startOffset <= point.offset) {
      const range = ranges[next++];

      while (active.length && active.at(-1)!.endOffset <= range.startOffset) {
        active.pop();
      }
      active.push(range);
    }
    while (active.length && active.at(-1)!.endOffset <= point.offset) {
      active.pop();
    }

    if (!active.length || active.at(-1)!.count === 0) {
      continue;
    }

    const fn = lookup(point);

    if (fn) {
      hits.add(fn);
    }
  }

  return [...hits];
}
