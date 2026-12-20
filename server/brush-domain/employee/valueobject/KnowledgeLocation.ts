export function knowledgeLocation(input: unknown) {
  const settings = input as { provider?: unknown; location?: unknown } | null;
  if (settings?.provider !== 'local' || typeof settings.location !== 'string' || settings.location.length > 1000) {
    throw new Error('请选择知识库来源并填写库标识或目录。');
  }
  return {provider:settings.provider,location:settings.location.trim()} as const;
}
