// Count keys as well as values. A single document can contain large code
// listings, chart data or markup even when it has very few blocks.
type Limits = {
  entries: number;
  total: number;
  perEntry: number;
  elementCost?: number;
  refreshOnHit?: boolean;
};

export function sizeCache<T extends {readonly length: number}>(limits: Limits) {
  const items = new Map<string, T>();
  const cost = (key: string, value: T) => key.length + value.length * (limits.elementCost ?? 1);
  let total = 0;
  return {
    get(key: string) {
      const value = items.get(key);
      if (limits.refreshOnHit && value !== undefined) {
        items.delete(key);
        items.set(key, value);
      }
      return value;
    },
    add(key: string, value: T) {
      const units = cost(key, value);
      if (units > limits.perEntry || items.has(key)) return;
      while (items.size >= limits.entries || total + units > limits.total) {
        const oldest = items.entries().next().value;
        if (!oldest) return;
        total -= cost(...oldest);
        items.delete(oldest[0]);
      }
      items.set(key, value);
      total += units;
    },
    clear() {
      items.clear();
      total = 0;
    }
  };
}
