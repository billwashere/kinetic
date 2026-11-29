import fs from 'fs-extra';
import path from 'path';
import { dirs } from '../../../lib/workspace.mjs';
import { loadKnowledge } from '../../../lib/knowledge';

/**
 * Images embedded by guides (`![alt](images/x.png)`), published once per version at
 * `<version>/guide-images/<path relative to the guides directory>`. Only files the guides can
 * reference (see GUIDE_IMAGE_EXTS in the engine) are emitted, so the guides directory is not mirrored wholesale.
 */
const TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};

async function walk(dir: string, base = dir): Promise<string[]> {
  const out: string[] = [];
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walk(p, base)));
    else if (TYPES[path.extname(e.name).toLowerCase()]) out.push(path.relative(base, p).split(path.sep).join('/'));
  }
  return out;
}

export async function getStaticPaths() {
  const knowledge = loadKnowledge();
  const root = dirs.guides;
  if (!knowledge || !root || !(await fs.pathExists(root))) return [];
  return (await walk(root)).map((rel) => ({ params: { version: knowledge.docsVersion, path: rel }, props: { rel } }));
}

export async function GET({ props }: { props: { rel: string } }) {
  const file = path.join(dirs.guides, props.rel);
  return new Response(await fs.readFile(file), {
    headers: { 'Content-Type': TYPES[path.extname(file).toLowerCase()] },
  });
}
