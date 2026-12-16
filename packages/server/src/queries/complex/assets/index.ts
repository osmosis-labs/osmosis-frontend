import {
  Asset as AssetListAsset,
  AssetList,
  MinimalAsset,
} from "@osmosis-labs/types";
import { CoinPretty } from "@osmosis-labs/unit";
import { makeMinimalAsset } from "@osmosis-labs/utils";
import { z } from "zod";

import { captureErrorAndReturn } from "../../../utils/error";
import { search, SearchSchema } from "../../../utils/search";
import { getAssetListIndex } from "./asset-list-index";
import { isAssetInCategories } from "./categories";

export const AssetFilterSchema = z.object({
  search: SearchSchema.optional(),
  onlyVerified: z.boolean().optional(),
  includePreview: z.boolean().optional(),
  categories: z.array(z.string()).optional(),
});
/** Params for filtering assets. */
export type AssetFilter = z.input<typeof AssetFilterSchema>;

/** Get an individual asset explicitly by it's denom (any type).
 *  @throws If asset not found. */
export function getAsset({
  assetLists,
  anyDenom,
}: {
  assetLists: AssetList[];
  anyDenom: string;
}): MinimalAsset {
  const assets = getAssets({
    assetLists,
    findMinDenomOrSymbol: anyDenom,
    includePreview: true,
  });
  const asset = assets[0];
  if (!asset) throw new Error(anyDenom + " not found in asset list");
  return asset;
}

/**
 * Retrieves an asset along with its variants from the provided asset lists.
 * Canonical asset is placed at the beginning of the array.
 *
 * @throws Will throw an error if the asset is not found in the asset lists.
 */
export function getAssetWithVariants({
  assetLists,
  anyDenom,
}: {
  assetLists: AssetList[];
  anyDenom: string;
}) {
  const asset = getAsset({
    assetLists,
    anyDenom,
  });

  if (!asset) throw new Error(anyDenom + " not found in asset list");

  const variants = getAssets({
    assetLists,
    includePreview: true,
  }).filter((a) => a?.variantGroupKey === asset.variantGroupKey);

  return (
    variants
      // place the canonical asset at the beginning
      .sort((a) => (a.coinMinimalDenom === asset.variantGroupKey ? -1 : 1))
  );
}

/** Returns minimal asset information for assets in asset list. Return values can double as the `Currency` type.
 *  Search was added to this function since members of the asset list type are search before mapped
 *  into minimal assets. See `searchableAssetListAssetKeys` for the keys that are searched.
 *
 *  Please avoid changing this function unless absolutely necessary.
 *  Instead, compose this function with other functions to get the data you need.
 *  The goal is to keep this function simple and lightweight. */
export function getAssets({
  assetLists,
  ...params
}: {
  assetLists: AssetList[];
  /** Explicitly match the base or symbol denom. */
  findMinDenomOrSymbol?: string;
} & AssetFilter): MinimalAsset[] {
  return filterAssetList(assetLists, params);
}

/**
 * This function coins to a CoinPretty if listed in asset list. This is useful for
 * converting raw assets returned from chain into coins listed in asset list.
 *
 * @param rawAssets An array of raw assets. Each raw asset is an object with an 'amount' and 'denom' property.
 *
 * @returns A promise that resolves to an array of CoinPretty objects. Each CoinPretty object represents an asset that is listed. Unlisted assets are filtered.
 */
export function mapRawCoinToPretty(
  assetLists: AssetList[],
  rawAssets: {
    amount: ConstructorParameters<typeof CoinPretty>[1];
    denom: string;
  }[]
): CoinPretty[] {
  return rawAssets
    .map(({ amount, denom }) => {
      try {
        const asset = getAsset({ assetLists, anyDenom: denom });
        return new CoinPretty(asset, amount);
      } catch (e) {
        return captureErrorAndReturn(e as Error, undefined);
      }
    })
    .filter((asset): asset is CoinPretty => !!asset);
}

/** Transform given asset list into an array of minimal asset types for user in frontend and apply given filters. */
function filterAssetList(
  assetLists: AssetList[],
  params: {
    findMinDenomOrSymbol?: string;
  } & AssetFilter
): MinimalAsset[] {
  let assetListAssets: AssetListAsset[];
  if (params.findMinDenomOrSymbol) {
    // Exact match on base denom or symbol, case-insensitive, every match in list order.
    // Indexed since this runs per pool reserve and per coin on most requests.
    const matches =
      getAssetListIndex(assetLists).byUpperDenomOrSymbol.get(
        params.findMinDenomOrSymbol.toUpperCase()
      ) ?? [];
    assetListAssets = params.includePreview
      ? matches
      : matches.filter((asset) => !asset.preview);
  } else {
    const index = getAssetListIndex(assetLists);
    assetListAssets = params.includePreview
      ? index.uniqueAssets
      : index.listedAssets;
    if (params.search) {
      const query = params.search.query.trim().toUpperCase();
      const exact = new Map<string, AssetListAsset>();
      for (const asset of index.byUpperDenomOrSymbol.get(query) ?? []) {
        if (
          asset.coinMinimalDenom.toUpperCase() === query &&
          (params.includePreview || !asset.preview) &&
          !exact.has(asset.coinMinimalDenom)
        )
          exact.set(asset.coinMinimalDenom, asset);
      }
      // A partial denom (e.g. "ibc/498A" or "factory/osmo1...") still finds
      // the assets it prefixes, as the previous exact Fuse pass did.
      const prefixed =
        exact.size || !query
          ? []
          : assetListAssets.filter((asset) =>
              asset.coinMinimalDenom.toUpperCase().startsWith(query)
            );
      assetListAssets = exact.size
        ? [...exact.values()].slice(0, params.search.limit)
        : prefixed.length
          ? prefixed.slice(0, params.search.limit)
          : search(assetListAssets, ["symbol", "name"], params.search, 0.2);
    }
  }

  // Filter by only verified
  if (params.onlyVerified) {
    assetListAssets = assetListAssets.filter((asset) => asset.verified);
  }

  // Filter categories
  const categories = params.categories;
  if (categories) {
    assetListAssets = assetListAssets.filter((asset) =>
      isAssetInCategories(asset, categories)
    );
  }

  // Transform into a more compact object
  return assetListAssets.map(makeMinimalAsset);
}

export * from "./asset-list-index";
export * from "./bridge";
export * from "./categories";
export * from "./config";
export * from "./ethereum";
export * from "./market";
export * from "./price";
export * from "./search-rank";
export * from "./user";
