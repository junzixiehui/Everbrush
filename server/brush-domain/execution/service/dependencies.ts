export function hasValidDependencies(tasks: readonly { key: string; dependsOn: readonly string[] }[]) {
  const resolved = new Set<string>();
  while (resolved.size < tasks.length) {
    const previousSize = resolved.size;
    for (const task of tasks) {
      if (task.dependsOn.every(key => resolved.has(key))) resolved.add(task.key);
    }
    if (resolved.size === previousSize) return false;
  }
  return true;
}
