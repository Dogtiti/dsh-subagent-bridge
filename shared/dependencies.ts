// Shared by scheduling, replay and preview. Include the seed, even on a
// diamond-shaped graph, without relying on task declaration order.
export function affected(tasks: readonly { name?: string; dependsOn?: string[] }[], seed: string) {
  const names = new Set([seed])
  for (let size = 0; size !== names.size; ) {
    size = names.size
    for (const task of tasks)
      if (task.name && task.dependsOn?.some((dep) => names.has(dep))) names.add(task.name)
  }
  return names
}
