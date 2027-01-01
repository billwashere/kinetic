import dotenv from 'dotenv';
import { defaultPaths, loadSources } from '../knowledge/source';
import { formatDiagnostic, hasErrors } from '../knowledge/model';
import { loadWorkspaceConfig } from '../engine/workspace-config';
import { checkMedia, type MediaLocale, type MediaPage } from '../lib/media';

dotenv.config();

/** `media:check`: every page that is not written-only must have a complete, current video in every locale. */
async function main(): Promise<void> {
  const paths = defaultPaths();
  const { input } = await loadSources(paths);
  const pages = input.skeleton as MediaPage[];
  const diagnostics = await checkMedia(
    paths.publicDir,
    paths.docsVersion,
    pages,
    input.locales as unknown as Record<string, MediaLocale>,
    loadWorkspaceConfig().config.media.narration,
  );
  for (const d of diagnostics) console.log(formatDiagnostic(d));
  const written = pages.filter((p) => p.videoless).length;
  console.log(`\n${hasErrors(diagnostics) ? '❌' : '✅'} ${pages.length - written} pages with video, ${written} written-only — ${diagnostics.length} problem(s)`);
  if (hasErrors(diagnostics)) process.exit(1);
}

main().catch((err) => {
  console.error('❌ media-check failed:', err);
  process.exit(1);
});
