// Tiny memoisation helper used by promo evaluation.
const stores = new Map();

export function memo(namespace, key, compute) {
  let store = stores.get(namespace);
  if (!store) stores.set(namespace, (store = new Map()));
  if (!store.has(key)) store.set(key, compute());
  return store.get(key);
}

export function clear(namespace) {
  if (namespace === undefined) stores.clear();
  else stores.delete(namespace);
}
