import type { GuideAudiencePolicy } from '../engine/workspace-config';
import type { Diagnostic } from './model';

/** Publication policy is opt-in per workspace. Scan raw Markdown, including code fences,
 * and reader-facing metadata; never scan private provenance or validation evidence. */
export function checkGuideAudience(
  policy: GuideAudiencePolicy,
  file: string,
  id: string,
  area: string | undefined,
  docType: string,
  body: string,
  publicFields: Record<string, string | string[] | undefined>,
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const add = (code: string, message: string) =>
    diagnostics.push({ severity: 'error', code, message, file, nodeId: id });
  const normalized = area?.trim().toLowerCase();
  const developer = normalized === policy.developerArea.trim().toLowerCase();
  if (policy.internalAreas.some((a) => a.trim().toLowerCase() === normalized)) {
    add('guide-internal-area', 'Internal documentation must live outside the published guides directory.');
  }
  if (developer && docType !== 'reference') {
    add('guide-developer-type', 'The developer area is reserved for reference guides.');
  }
  const entries: { where: string; text: string }[] = body
    .split('\n')
    .map((text, i) => ({ where: `body line ${i + 1}`, text }));
  for (const [field, value] of Object.entries(publicFields)) {
    const values = Array.isArray(value) ? value : value === undefined ? [] : [value];
    values.forEach((text, i) => entries.push({ where: `frontmatter ${field}${Array.isArray(value) ? `[${i}]` : ''}`, text }));
  }
  for (const rule of policy.rules) {
    if (rule.audience === 'non-developer' && developer) continue;
    const pattern = new RegExp(rule.pattern, 'i');
    for (const { where, text } of entries) {
      // Exceptions remove only an exact literal from inspection, not the containing line.
      const candidate = rule.allow.reduce((line, allowed) => {
        const escaped = allowed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        // A permitted path is not a prefix exemption for more paths or query strings.
        return line.replace(new RegExp(escaped + '(?=$|[\\s`"\')>,;]|\\.(?![\\w/]))', 'g'), ' ');
      }, text);
      if (pattern.test(candidate)) {
        add(`guide-audience-${rule.code}`, `${where}: ${rule.message}`);
      }
    }
  }
  return diagnostics;
}
