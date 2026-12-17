// Ограничение частоты запросов в памяти: от перебора и от случайной нагрузки на бесплатные узлы.
const hits = new Map<string, number[]>();

export function allow(key: string, max: number, windowMs: number, now = Date.now()): boolean {
  const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= max) {
    hits.set(key, recent);
    return false;
  }
  recent.push(now);
  hits.set(key, recent);
  return true;
}

setInterval(() => {
  const old = Date.now() - 3_600_000;
  for (const [k, v] of hits) if (!v.length || v[v.length - 1]! < old) hits.delete(k);
}, 600_000).unref();
