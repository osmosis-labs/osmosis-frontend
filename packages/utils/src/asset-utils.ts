import type { Asset, AssetList, MinimalAsset } from "@osmosis-labs/types";

type Entry = { asset: Asset; position: number };
type AssetIndex = {
  symbols: Map<string, Entry>;
  sources: Map<string, Entry>;
  denoms: Map<string, Entry>;
  geckoIds: Map<string, Entry>;
  variants: Map<string, Asset[]>;
  lists: { assets: Asset[]; length: number }[];
};

// Identifiers and ordering within each asset array are immutable snapshots.
// Rebuild if a list is replaced, reordered, added to, or removed.
const indexes = new WeakMap<AssetList[], AssetIndex>();

function assetIndex(assetLists: AssetList[]): AssetIndex {
  const cached = indexes.get(assetLists);
  if (
    cached &&
    cached.lists.length === assetLists.length &&
    cached.lists.every(
      ({ assets, length }, i) =>
        assets === assetLists[i].assets && assets.length === length
    )
  )
    return cached;

  const index: AssetIndex = {
    symbols: new Map(),
    sources: new Map(),
    denoms: new Map(),
    geckoIds: new Map(),
    variants: new Map(),
    lists: assetLists.map(({ assets }) => ({ assets, length: assets.length })),
  };
  let position = 0;
  for (const { assets } of assetLists) {
    for (const asset of assets) {
      const entry = { asset, position: position++ };
      if (!index.symbols.has(asset.symbol))
        index.symbols.set(asset.symbol, entry);
      if (!index.sources.has(asset.sourceDenom))
        index.sources.set(asset.sourceDenom, entry);
      if (!index.denoms.has(asset.coinMinimalDenom))
        index.denoms.set(asset.coinMinimalDenom, entry);
      if (asset.coingeckoId && !index.geckoIds.has(asset.coingeckoId))
        index.geckoIds.set(asset.coingeckoId, entry);
      if (asset.variantGroupKey) {
        const group = index.variants.get(asset.variantGroupKey);
        if (group) group.push(asset);
        else index.variants.set(asset.variantGroupKey, [asset]);
      }
    }
  }
  indexes.set(assetLists, index);
  return index;
}

/** Find asset in asset list config given any of the available identifiers. */
export function getAssetFromAssetList({
  symbol,
  /** Denom as it exists on source chain. */
  sourceDenom,
  coinMinimalDenom,
  coinGeckoId,
  assetLists,
}: {
  symbol?: string;
  sourceDenom?: string;
  coinMinimalDenom?: string;
  coinGeckoId?: string;
  assetLists: AssetList[];
}) {
  if (!symbol && !sourceDenom && !coinGeckoId && !coinMinimalDenom) {
    return undefined;
  }

  const index = assetIndex(assetLists);
  // The old find() used OR, so list order wins over identifier order.
  let first: Entry | undefined;
  for (const candidate of [
    symbol && index.symbols.get(symbol),
    sourceDenom && index.sources.get(sourceDenom),
    coinGeckoId && index.geckoIds.get(coinGeckoId),
    coinMinimalDenom !== undefined && index.denoms.get(coinMinimalDenom),
  ]) {
    if (candidate && (!first || candidate.position < first.position))
      first = candidate;
  }
  const asset = first?.asset;
  if (!asset) return undefined;

  return {
    sourceDenom: asset.sourceDenom,
    coinMinimalDenom: asset.coinMinimalDenom,
    symbol: asset.symbol,
    coinGeckoId: asset.coingeckoId,
    priceInfo: asset.price,
    decimals: asset.decimals,
    rawAsset: asset,
    currency: {
      coinDenom: asset.symbol,
      coinMinimalDenom: asset.coinMinimalDenom,
      coinDecimals: asset.decimals,
      coinImageUrl: asset.relative_image_url,
    },
  };
}

/** Convert an asset list asset into an asset with minimal content and that
 *  is compliant with the `Currency` type.
 *  This was done as a way to provide a proxy into the asset list (derisk) type and
 *  provide future flexibility/adaptability. */
export function makeMinimalAsset(assetListAsset: Asset): MinimalAsset {
  const {
    decimals,
    symbol,
    coinMinimalDenom,
    relative_image_url,
    coingeckoId,
    name,
    unstable,
    unstableReason,
    lastDowntimeDate,
    lastRecoveryDate,
    disabled,
    haltDeposits,
    depositHaltReason,
    haltWithdrawals,
    withdrawalHaltReason,
    plannedShutdownDate,
    verified,
    isAlloyed,
    contract,
    variantGroupKey,
    tooltipMessage,
  } = assetListAsset;

  return {
    coinDenom: symbol,
    coinName: name,
    coinMinimalDenom,
    coinDecimals: decimals,
    coinGeckoId: coingeckoId,
    coinImageUrl: relative_image_url,
    isUnstable: unstable,
    unstableReason,
    lastDowntimeDate,
    lastRecoveryDate,
    areTransfersDisabled: disabled,
    areDepositsHalted: Boolean(haltDeposits),
    depositHaltReason,
    areWithdrawalsHalted: Boolean(haltWithdrawals),
    withdrawalHaltReason,
    plannedShutdownDate,
    isVerified: verified,
    variantGroupKey,
    isAlloyed,
    contract,
    tooltipMessage,
  };
}

export function isSameVariant(
  assetLists: AssetList[],
  rootAssetDenom: string,
  compareAssetDenom: string
): boolean {
  const index = assetIndex(assetLists);
  const rootAsset = index.denoms.get(rootAssetDenom)?.asset;
  const compareAsset = index.denoms.get(compareAssetDenom)?.asset;

  if (!rootAsset && !compareAsset) {
    return false;
  }

  if (!rootAsset) {
    // Try recursively with compare asset as root
    return isSameVariant(assetLists, compareAssetDenom, rootAssetDenom);
  }

  // directly compare variantGroupKey
  if (
    compareAsset &&
    rootAsset.variantGroupKey === compareAsset.variantGroupKey
  ) {
    return true;
  }

  // compare all counterparty entries for same variant
  if (rootAsset.variantGroupKey) {
    for (const asset of index.variants.get(rootAsset.variantGroupKey) ?? []) {
      for (const counterparty of asset.counterparty) {
        if (
          "address" in counterparty &&
          counterparty.address.toLowerCase() === compareAssetDenom.toLowerCase()
        ) {
          return true;
        }
        if (
          "sourceDenom" in counterparty &&
          counterparty.sourceDenom.toLowerCase() ===
            compareAssetDenom.toLowerCase()
        ) {
          return true;
        }
      }
    }
  }

  return false;
}
