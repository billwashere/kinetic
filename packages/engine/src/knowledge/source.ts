import fs from 'fs-extra';
import path from 'path';
import { resolvePath, loadWorkspaceConfig, type GuideAudiencePolicy } from '../engine/workspace-config';
import { validateLocale } from '../engine/locale-schema';
import { DEFAULT_LOCALE } from './registry';
import { loadKnowledgeDir } from './loader';
import { loadGuidesDir, guideAnchors } from './guides';
import { validateKnowledge } from './validate';
import { compileKnowledge, type ArtifactMap } from './compile';
import { compileLearning, parseLearningFile, type LearningFile } from './learning';
import { compileHelp } from './help';
import type {
  Diagnostic,
  KnowledgeInput,
  ParsedNode,
  SkeletonPage,
  ValidationResult,
} from './model';

export interface SourcePaths {
  /** Engine package root (cwd for all pipeline scripts). */
  engineRoot: string;
  knowledgeDir: string;
  /** Optional directory of user guides imported as `guide` nodes. */
  guidesDir?: string;
  guideAudiencePolicy?: GuideAudiencePolicy;
  /** Learning paths and playlists (`*.json`); a missing directory means none. */
  learningDir?: string;
  localesDir: string;
  generatedDir: string;
  publicDir: string;
  /** Root `file` evidence paths resolve against. */
  repoRoot: string;
  /** Directory holding kinetic.config.json (the host monorepo when Kinetic is vendored). `file` evidence also resolves here. */
  workspaceRoot?: string;
  docsVersion: string;
}

export function findRepoRoot(from: string): string {
  let dir = path.resolve(from);
  for (;;) {
    if (fs.existsSync(path.join(dir, 'pnpm-workspace.yaml'))) return dir;
    const up = path.dirname(dir);
    if (up === dir) return path.resolve(from);
    dir = up;
  }
}

export function defaultPaths(engineRoot = process.cwd()): SourcePaths {
  return {
    engineRoot,
    knowledgeDir:
      process.env.KINETIC_KNOWLEDGE_DIR ??
      resolvePath('knowledge', path.join(engineRoot, 'content/knowledge')),
    guidesDir:
      process.env.KINETIC_GUIDES_DIR || resolvePath('guides', '') || undefined,
    guideAudiencePolicy: loadWorkspaceConfig().config.guideAudiencePolicy,
    learningDir:
      process.env.KINETIC_LEARNING_DIR ??
      resolvePath('learning', path.join(engineRoot, 'content/learning')),
    localesDir:
      process.env.KINETIC_LOCALES_DIR ??
      resolvePath('locales', path.join(engineRoot, 'content/locales')),
    generatedDir:
      process.env.KINETIC_GENERATED_DIR ??
      resolvePath('generated', path.join(engineRoot, 'generated')),
    publicDir:
      process.env.KINETIC_PUBLIC_DIR ?? resolvePath('public', path.join(engineRoot, 'public')),
    repoRoot: findRepoRoot(engineRoot),
    workspaceRoot: loadWorkspaceConfig().configDir ?? undefined,
    docsVersion: process.env.DOCS_VERSION || 'v1.0',
  };
}

export interface LoadedKnowledge {
  paths: SourcePaths;
  authored: ParsedNode[];
  input: KnowledgeInput;
  dirOf: Record<string, 'ltr' | 'rtl'>;
  /** Problems found while reading sources, before graph validation. */
  loadDiagnostics: Diagnostic[];
  /** Parsed learning paths and playlists, validated against the graph in buildKnowledge. */
  learning: { file: string; item: LearningFile }[];
}

export async function loadSources(paths: SourcePaths): Promise<LoadedKnowledge> {
  const loadDiagnostics: Diagnostic[] = [];

  const { nodes, diagnostics } = await loadKnowledgeDir(paths.knowledgeDir, paths.repoRoot);
  loadDiagnostics.push(...diagnostics);
  if (paths.guidesDir) {
    const g = await loadGuidesDir(paths.guidesDir, paths.repoRoot, paths.guideAudiencePolicy);
    nodes.push(...g.nodes);
    loadDiagnostics.push(...g.diagnostics);
  }

  const learning: LoadedKnowledge['learning'] = [];
  if (paths.learningDir && (await fs.pathExists(paths.learningDir))) {
    const files = (await fs.readdir(paths.learningDir)).filter((f) => f.endsWith('.json')).sort();
    for (const f of files) {
      const file = path.relative(paths.repoRoot, path.join(paths.learningDir, f)).split(path.sep).join('/');
      let data: unknown;
      try {
        data = await fs.readJson(path.join(paths.learningDir, f));
      } catch (e) {
        loadDiagnostics.push({ severity: 'error', code: 'invalid-learning', message: (e as Error).message, file });
        continue;
      }
      const r = parseLearningFile({ file, data });
      loadDiagnostics.push(...r.diagnostics);
      if (r.item) learning.push({ file, item: r.item });
    }
  }

  const skeletonPath = path.join(paths.generatedDir, paths.docsVersion, 'extracted-skeleton.json');
  let skeleton: SkeletonPage[] = [];
  if (await fs.pathExists(skeletonPath)) skeleton = await fs.readJson(skeletonPath);
  else
    loadDiagnostics.push({
      // A guides-only site has no recorded walkthroughs, so there is nothing to extract.
      severity: paths.guidesDir ? 'warning' : 'error',
      code: 'missing-skeleton',
      message: `no skeleton at ${path.relative(paths.repoRoot, skeletonPath)} — run "pnpm test:docs" or set DOCS_VERSION`,
    });

  const locales: KnowledgeInput['locales'] = {};
  const dirOf: LoadedKnowledge['dirOf'] = {};
  const files = (await fs.pathExists(paths.localesDir))
    ? (await fs.readdir(paths.localesDir)).filter((f) => f.endsWith('.json')).sort()
    : [];
  for (const f of files) {
    const code = path.basename(f, '.json');
    const rel = path
      .relative(paths.repoRoot, path.join(paths.localesDir, f))
      .split(path.sep)
      .join('/');
    try {
      const data = validateLocale(await fs.readJson(path.join(paths.localesDir, f)), rel);
      locales[code] = data;
      dirOf[code] = data.dir;
    } catch (e) {
      loadDiagnostics.push({
        severity: 'error',
        code: 'invalid-locale',
        message: (e as Error).message,
        file: rel,
      });
    }
  }

  const roots = [paths.repoRoot, paths.workspaceRoot].filter((r): r is string => !!r);
  const checkFile: KnowledgeInput['checkFile'] = (p, symbol) => {
    let result: ReturnType<KnowledgeInput['checkFile']> = 'missing-file';
    for (const root of [...new Set(roots)]) {
      const abs = path.resolve(root, p);
      // Evidence must point inside a known root; reject traversal rather than reading arbitrary files.
      if (!abs.startsWith(root + path.sep) || !fs.existsSync(abs) || !fs.statSync(abs).isFile())
        continue;
      if (!symbol || fs.readFileSync(abs, 'utf8').includes(symbol)) return 'ok';
      result = 'missing-symbol';
    }
    return result;
  };

  return {
    paths,
    authored: nodes,
    dirOf,
    loadDiagnostics,
    learning,
    input: { nodes, skeleton, locales, defaultLocale: DEFAULT_LOCALE, checkFile },
  };
}

export interface KnowledgeBuild {
  loaded: LoadedKnowledge;
  validation: ValidationResult;
  diagnostics: Diagnostic[];
  /** Files keyed relative to `knowledge/` in the release. Empty if validation produced errors. */
  artifacts: ArtifactMap;
}

export async function buildKnowledge(paths: SourcePaths = defaultPaths()): Promise<KnowledgeBuild> {
  const loaded = await loadSources(paths);
  const validation = validateKnowledge(loaded.input);
  const learning = compileLearning(loaded.learning, validation.graph.nodes, {
    anchors: new Map(loaded.authored.filter((n) => n.kind === 'guide').map((n) => [n.id, guideAnchors(n.body)])),
    steps: new Map(
      loaded.input.skeleton.map((p) => [p.pageId, new Set(p.steps.filter((s) => s.type === 'action' || s.type === 'assertion').map((s) => s.stepId))]),
    ),
  });
  const diagnostics = [...loaded.loadDiagnostics, ...validation.diagnostics, ...learning.diagnostics];
  const failed = diagnostics.some((d) => d.severity === 'error');
  const artifacts: ArtifactMap = failed
    ? new Map()
    : compileKnowledge(validation, loaded.authored, loaded.dirOf, DEFAULT_LOCALE);
  if (!failed) {
    artifacts.set('learning.json', JSON.stringify(learning.output, null, 2) + '\n');
    const help = compileHelp(learning.output, validation.graph.nodes, loaded.input.skeleton, validation.text, paths.docsVersion, DEFAULT_LOCALE);
    artifacts.set('help.json', JSON.stringify(help, null, 2) + '\n');
  }
  return { loaded, validation, diagnostics, artifacts };
}
