import { isScalar, parseDocument } from 'yaml';

export function readSkillFrontMatter(content: string) {
  const match = content.match(/^(\uFEFF?---\r?\n)([\s\S]*?)(^---[ \t]*(?:\r?\n|$))/mu);
  if (!match || match.index !== 0) return undefined;
  const yaml = match[2];
  const document = parseDocument(yaml);
  const node = document.get('description', true);
  const description = !document.errors.length && isScalar(node) && typeof node.value === 'string' && node.range
    ? { text: node.value, start: match[1].length + node.range[0], end: match[1].length + node.range[1] }
    : undefined;
  return { yaml, length: match[0].length, description };
}

export function hasEnglishSkillDescription(content: string) {
  const text = readSkillFrontMatter(content)?.description?.text ?? '';
  const latin = text.match(/\p{Script=Latin}/gu)?.length ?? 0;
  const han = text.match(/\p{Script=Han}/gu)?.length ?? 0;
  return latin > han * 5 && latin > 0;
}
