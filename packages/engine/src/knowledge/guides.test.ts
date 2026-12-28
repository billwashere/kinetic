import { describe, expect, it } from 'vitest';
import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import { headingSlug, loadGuidesDir, parseGuideFile, type GuideContext } from './guides';
import { buildKnowledge } from './source';

const ctx = (extra: Record<string, string[]> = {}): GuideContext => ({
  anchors: new Map([
    ['g/a.md', new Set(['setup', '2-next-step'])],
    ...Object.entries(extra).map(([k, v]) => [k, new Set(v)] as const),
  ]),
  exists: (p) => p === 'g/readme.txt' || p === 'g/images/a.png' || p === 'g/images/a.txt',
});

const doc = (fm: string, body: string) => `---\n${fm}\n---\n${body}`;
const codes = (r: ReturnType<typeof parseGuideFile>) => r.diagnostics.map((d) => d.code);

describe('headingSlug', () => {
  it('matches GitHub anchors', () => {
    expect(headingSlug('2. Next step')).toBe('2-next-step');
    expect(headingSlug('Variations, additional `services`')).toBe('variations-additional-services');
  });
});

describe('guide images', () => {
  const run = (body: string) => codes(parseGuideFile(doc('type: explanation\nappliesTo: "1.0"', `# T\n\nIntro.\n\n${body}`), 'g/a.md', ctx()));
  it('accepts an existing image with alt text', () => {
    const c = run('![The list](images/a.png)');
    expect(c).not.toContain('broken-image');
    expect(c).not.toContain('image-no-alt');
  });
  it('reports a missing file, empty alt, remote and unsupported images', () => {
    expect(run('![x](images/missing.png)')).toContain('broken-image');
    expect(run('![](images/a.png)')).toContain('image-no-alt');
    expect(run('![x](https://example.com/a.png)')).toContain('remote-image');
    expect(run('![x](images/a.txt)')).toContain('unsupported-image');
  });
  it('ignores images inside code fences', () => {
    expect(run('```\n![x](images/missing.png)\n```')).not.toContain('broken-image');
  });
});

describe('parseGuideFile', () => {
  it('derives id, title and summary', () => {
    const r = parseGuideFile(doc('type: explanation\nappliesTo: "1.0"', '# Parties\n\nA party is a counterparty.\n'), 'g/a.md', ctx());
    expect(r.node?.id).toBe('guide:a');
    expect(r.node?.title).toBe('Parties');
    expect(r.node?.summary).toBe('A party is a counterparty.');
    expect(r.node?.guide?.docType).toBe('explanation');
  });

  it('reads an optional functional area and rejects an empty one', () => {
    const ok = parseGuideFile(doc('type: how-to\narea: Finance', '# T\n\nBody.'), 'g/a.md', ctx());
    expect(ok.node?.guide?.area).toBe('Finance');
    expect(parseGuideFile(doc('type: how-to', '# T\n\nBody.'), 'g/a.md', ctx()).node?.guide?.area).toBeUndefined();
    expect(codes(parseGuideFile(doc("type: how-to\narea: ''", '# T\n\nx'), 'g/a.md', ctx()))).toContain('invalid-frontmatter');
  });

  it('turns related and follows into edges', () => {
    const r = parseGuideFile(doc('type: how-to\nfollows: [guide:x]\nrelated: [guide:y]', '# T\n\nBody.'), 'g/a.md', ctx());
    expect(r.node?.relationships.map((e) => e.type)).toEqual(['follows', 'related_to']);
  });

  it('rejects an unknown type and unknown fields', () => {
    expect(codes(parseGuideFile(doc('type: essay', '# T\n\nx'), 'g/a.md', ctx()))).toContain('invalid-frontmatter');
    expect(codes(parseGuideFile(doc('type: how-to\nbogus: 1', '# T\n\nx'), 'g/a.md', ctx()))).toContain('invalid-frontmatter');
  });

  it('errors on a verified claim without machine evidence', () => {
    const fm = 'type: explanation\nverification:\n  status: verified\n  reviewedAt: 2026-01-01';
    expect(codes(parseGuideFile(doc(fm, '# T\n\nx'), 'g/a.md', ctx()))).toContain('verified-without-evidence');
    const ok = `${fm}\nevidence:\n  - type: file\n    path: a.ts`;
    expect(codes(parseGuideFile(doc(ok, '# T\n\nx'), 'g/a.md', ctx()))).not.toContain('verified-without-evidence');
  });

  it('flags broken links and anchors but not external or existing ones', () => {
    const body = '# T\n\nSee [a](#setup), [b](#nope), [c](missing.md), [d](readme.txt), [e](https://x.test/y), [f](a.md#2-next-step).';
    const r = parseGuideFile(doc('type: explanation', body), 'g/a.md', ctx());
    expect(r.diagnostics.filter((d) => d.severity === 'error').map((d) => d.code).sort()).toEqual(['broken-anchor', 'broken-link']);
  });

  it('ignores links inside code fences', () => {
    const body = '# T\n\nx\n\n```\n[a](missing.md)\n```\n';
    expect(codes(parseGuideFile(doc('type: explanation', body), 'g/a.md', ctx()))).not.toContain('broken-link');
  });

  it('flags vague link text and unexplained diagrams', () => {
    const body = '# T\n\nSee [here](https://x.test).\n\n```\nA ──► B\n```\n\n## Next\n';
    const c = codes(parseGuideFile(doc('type: explanation', body), 'g/a.md', ctx()));
    expect(c).toContain('vague-link-text');
    expect(c).toContain('diagram-no-text');
  });

  it('applies procedure gates to how-to guides only', () => {
    const body = '# Create a thing\n\nMake a draft.\n\n- Fill the form\n';
    const howTo = codes(parseGuideFile(doc('type: how-to', body), 'g/a.md', ctx()));
    for (const c of ['no-procedure', 'no-starting-point', 'no-outcome', 'no-verification', 'no-recovery'])
      expect(howTo).toContain(c);
    expect(howTo).toContain('draft-without-activation');
    const expl = codes(parseGuideFile(doc('type: explanation', body), 'g/a.md', ctx()));
    expect(expl).not.toContain('no-procedure');
  });

  it('accepts a complete procedure', () => {
    const body = `# Do it\n\n1. Open **Settings → Things**.\n2. Select **Save**, then **Activate**.\n\nVerify that the status shows Active. If it does not, check the prerequisites.\n`;
    const fm = 'type: how-to\noutcome: A thing is active.\nappliesTo: "1.0"';
    expect(parseGuideFile(doc(fm, body), 'g/a.md', ctx()).diagnostics.filter((d) => d.code !== 'unverified-ui-labels')).toEqual([]);
  });
});

describe('headings, callouts and page facts', () => {
  const run = (body: string, fm = 'type: explanation\nappliesTo: "1.0"') => parseGuideFile(doc(fm, `# T\n\nIntro.\n\n${body}`), 'g/a.md', ctx());

  it('reports numbered headings once and vague headings each, but not a plain leading number', () => {
    const c = codes(run('## 1. Set up\n\n### 1.1 Accounts\n\n## Other information\n\n## 2. Notes\n'));
    expect(c.filter((x) => x === 'numbered-headings')).toHaveLength(1);
    expect(c.filter((x) => x === 'vague-heading')).toHaveLength(2);
    const ok = codes(run('## 3 ways to pay\n\n## Notes on tax\n\n```\n## 1. Code\n```\n'));
    expect(ok).not.toContain('numbered-headings');
    expect(ok).not.toContain('vague-heading');
  });

  it('accepts known callouts and rejects unknown or malformed ones', () => {
    expect(run('> [!IMPORTANT]\n> Posting cannot be undone.').diagnostics).toEqual([]);
    expect(codes(run('> [!TIP]\n> x'))).toContain('unknown-callout');
    expect(codes(run('> [!NOTE] same line'))).toContain('malformed-callout');
    expect(codes(run('> [!NOTE]\n\ntext'))).toContain('malformed-callout');
    expect(run('> An ordinary quote.').diagnostics).toEqual([]);
  });

  it('counts a result callout as a way to verify completion', () => {
    const fm = 'type: how-to\nappliesTo: "1.0"';
    expect(codes(run('1. Select it.\n', fm))).toContain('no-verification');
    expect(codes(run('1. Select it.\n\n> [!RESULT]\n> The bill is Paid.\n', fm))).not.toContain('no-verification');
  });

  it('reads difficulty and estimated time', () => {
    const g = run('x', 'type: how-to\ndifficulty: beginner\nestimatedTime: 10 minutes').node?.guide;
    expect([g?.difficulty, g?.estimatedTime]).toEqual(['beginner', '10 minutes']);
    expect(codes(run('x', 'type: how-to\ndifficulty: easy'))).toContain('invalid-frontmatter');
  });
});

describe('loadGuidesDir mermaid', () => {
  const write = async (diagram: string) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'guides-'));
    await fs.writeFile(
      path.join(dir, 'flow.md'),
      doc('type: explanation\nappliesTo: "1.0"', `# Flow\n\nHow it flows.\n\n\`\`\`mermaid\n${diagram}\n\`\`\`\n\nText explanation: A leads to B.\n`),
    );
    return dir;
  };
  it('reports a diagram that does not parse as an error naming the file and line', async () => {
    const dir = await write('flowchart TD\n  A --> --> B');
    const { diagnostics } = await loadGuidesDir(dir, dir);
    const d = diagnostics.find((x) => x.code === 'invalid-diagram');
    expect(d?.severity).toBe('error');
    expect(d?.file).toBe('flow.md');
    expect(d?.message).toMatch(/line \d+/);
  });
  it('accepts a valid diagram', async () => {
    const dir = await write('flowchart TD\n  A --> B');
    const { diagnostics } = await loadGuidesDir(dir, dir);
    expect(diagnostics.find((x) => x.code === 'invalid-diagram')).toBeUndefined();
  });
});

describe('workspace audience publication gate', () => {
  const policy = {
    developerArea: 'Developer',
    internalAreas: ['Internal', 'Engineering', 'Operator'],
    rules: [
      { code: 'api', audience: 'non-developer' as const, pattern: '/api/', message: 'Move API material to a developer reference.', allow: ['/api/oauth/callback'] },
      { code: 'repo-path', audience: 'all' as const, pattern: '(?:scripts|tests)/', message: 'Keep repository paths internal.', allow: [] },
    ],
  };
  const run = (fm: string, body: string) => parseGuideFile(doc(fm, `# T\n\nIntro.\n\n${body}`), 'g/a.md', ctx(), policy);
  it('blocks routes in prose, tables, code fences, and public frontmatter', () => {
    for (const body of ['Use /api/payment.', '| Request | GET /api/payment |', '\x60\x60\x60http\nPOST /api/payment\n\x60\x60\x60']) {
      expect(run('type: how-to\narea: Finance', body).diagnostics).toEqual(expect.arrayContaining([
        expect.objectContaining({ severity: 'error', code: 'guide-audience-api' }),
      ]));
    }
    expect(codes(run('type: how-to\narea: Finance\nstartingPoint: /api/payment', 'Start.'))).toContain('guide-audience-api');
  });
  it('allows a developer reference, but never internal scripts and never an internal area', () => {
    expect(codes(run('type: reference\narea: Developer', 'GET /api/payment'))).not.toContain('guide-audience-api');
    expect(codes(run('type: reference\narea: Developer', 'Run scripts/deploy.sh'))).toContain('guide-audience-repo-path');
    expect(codes(run('type: how-to\narea: Developer', 'Start.'))).toContain('guide-developer-type');
    expect(codes(run('type: reference\narea: Internal', 'Start.'))).toContain('guide-internal-area');
  });
  it('permits literal customer-facing inputs and private evidence, not another route beside an exception', () => {
    const fm = 'type: how-to\narea: Finance\nprovenance:\n  note: Checked /api/payment\nevidence:\n  - type: file\n    path: tests/a.ts';
    expect(codes(run(fm, 'Copy /api/oauth/callback.'))).not.toContain('guide-audience-api');
    expect(codes(run(fm, 'Copy /api/oauth/callback. Then GET /api/payment.'))).toContain('guide-audience-api');
    expect(codes(run(fm, 'GET /api/oauth/callback/other'))).toContain('guide-audience-api');
    expect(codes(run(fm, 'Choose Save.'))).not.toContain('guide-audience-repo-path');
  });
  it('returns audience findings from directory loading, the same path used by release builds', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'guide-audience-'));
    try {
      await fs.writeFile(path.join(dir, 'a.md'), doc('type: how-to\narea: Finance', '# T\n\nGET /api/payment.'));
      expect((await loadGuidesDir(dir, dir, policy)).diagnostics).toEqual(expect.arrayContaining([
        expect.objectContaining({ severity: 'error', code: 'guide-audience-api', file: 'a.md' }),
      ]));
      expect((await loadGuidesDir(dir, dir)).diagnostics.map((d) => d.code)).not.toContain('guide-audience-api');
    } finally {
      await fs.remove(dir);
    }
  });
  it('blocks generated knowledge artifacts when a published guide violates the policy', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'guide-publication-'));
    try {
      const guidesDir = path.join(root, 'guides');
      const localesDir = path.join(root, 'locales');
      const generatedDir = path.join(root, 'generated');
      await fs.ensureDir(guidesDir);
      await fs.ensureDir(localesDir);
      await fs.outputJson(path.join(localesDir, 'en-US.json'), { locale: 'en-US', dir: 'ltr', pages: {}, strings: {} });
      const file = path.join(guidesDir, 'a.md');
      const paths = {
        engineRoot: root, repoRoot: root, guidesDir, guideAudiencePolicy: policy,
        localesDir, generatedDir, knowledgeDir: path.join(root, 'knowledge'),
        publicDir: path.join(root, 'public'), docsVersion: 'v1.0',
      };
      await fs.writeFile(file, doc('type: explanation\narea: Finance', '# T\n\nSelect Save.'));
      expect((await buildKnowledge(paths)).artifacts.size).toBeGreaterThan(0);
      await fs.writeFile(file, doc('type: explanation\narea: Finance', '# T\n\nGET /api/payment.'));
      const rejected = await buildKnowledge(paths);
      expect(rejected.diagnostics).toEqual(expect.arrayContaining([
        expect.objectContaining({ severity: 'error', code: 'guide-audience-api' }),
      ]));
      expect(rejected.artifacts.size).toBe(0);
    } finally {
      await fs.remove(root);
    }
  });
});
