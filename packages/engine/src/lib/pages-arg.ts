/** `--pages a,b`: the page ids a pipeline script should limit itself to, or null for all of them. */
export function pagesArg(argv: string[] = process.argv): Set<string> | null {
  const i = argv.indexOf('--pages');
  if (i < 0) return null;
  const ids = (argv[i + 1] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!ids.length || argv[i + 1].startsWith('--')) throw new Error('--pages needs a comma-separated list of page ids');
  return new Set(ids);
}
