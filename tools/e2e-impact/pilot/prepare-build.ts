import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, join, relative } from 'node:path';

import { baseline, git, root } from './model';

const require = createRequire(import.meta.url);
// Astro already uses MagicString for its source maps.
const { MagicString } = createRequire(require.resolve('astro/package.json'))('magic-string') as {
  MagicString: new (source: string) => {
    generateMap: (options: { source: string; includeContent: boolean; hires: boolean }) => { toString: () => string };
  };
};

export function copiedScriptMap(source: string, original: Buffer, emitted: Buffer): string | undefined {
  if (original.equals(emitted)) {
    return new MagicString(original.toString('utf8'))
      .generateMap({ source, includeContent: true, hires: true })
      .toString();
  }
}

export function prepareBuild(): void {
  baseline();
  const directory = join(root, 'dist/apps/web/site/client/_astro');
  const assets = readdirSync(directory);
  const sources = git('ls-files', '-z', '--', 'apps/web/site/src/scripts').split('\0');

  // Vite copies ?url&no-inline scripts as assets. Map only byte-identical copies of tracked sources.
  for (const source of sources.filter((file) => file.endsWith('.js'))) {
    const original = readFileSync(join(root, source));
    const stem = basename(source, '.js');
    const matchingAssets = assets.filter((file) => file.startsWith(`${stem}.`) && file.endsWith('.js'));

    for (const asset of matchingAssets) {
      const file = join(directory, asset);

      if (existsSync(`${file}.map`)) {
        continue;
      }

      const map = copiedScriptMap(relative(directory, join(root, source)), original, readFileSync(file));

      if (!map) {
        throw new Error('copied_script_content_mismatch');
      }

      writeFileSync(`${file}.map`, map, { flag: 'wx', mode: 0o600 });
    }
  }
}
