import Fuse from "fuse.js";
import { z } from "zod";

export type Search = Readonly<z.infer<typeof SearchSchema>>;
export const SearchSchema = z.object({
  query: z.string(),
  limit: z.number().optional(),
});

// Only reuse indexes for immutable snapshots. Keep one configuration per array.
const indexes = new WeakMap<object[], { key: string; fuse: Fuse<object> }>();
/** Searches a list of items by given search params - a query and limit - into a new array. */
export function search<TItem extends object>(
  data: TItem[],
  keys: string[],
  search: Search,
  threshold = 0.4
): TItem[] {
  const key = JSON.stringify([keys, threshold]);
  const cached = indexes.get(data);
  const fuse =
    cached?.key === key
      ? (cached.fuse as Fuse<TItem>)
      : new Fuse(data, {
          keys,
          threshold,
          useExtendedSearch: true,
        });

  if (Object.isFrozen(data) && cached?.key !== key)
    indexes.set(data, { key, fuse: fuse as Fuse<object> });
  return fuse
    .search(search.query)
    .map(({ item }) => item)
    .slice(0, search.limit);
}
