import {
  Asset as AssetListAsset,
  AssetList,
  MinimalAsset,
} from "@osmosis-labs/types";

import { getAssetListIndex } from "./asset-list-index";

/** A bridgeable asset. */
export type BridgeAsset = {
  transferMethods: AssetListAsset["transferMethods"];
  counterparty: AssetListAsset["counterparty"];
};

/** Appends bridge info to a given asset. If asset is not found in asset list, empty bridge info will be returned.
 *  @throws if a given asset is not found in asset list.
 */
export function getBridgeAsset<TAsset extends MinimalAsset>(
  assetLists: AssetList[],
  asset: TAsset
): TAsset & BridgeAsset {
  const assetListAsset = getAssetListIndex(assetLists).byMinimalDenom.get(
    asset.coinMinimalDenom
  )?.asset;

  if (!assetListAsset)
    throw new Error("Bridge asset not found in asset list: " + asset.coinDenom);

  return {
    ...asset,
    transferMethods: assetListAsset.transferMethods,
    counterparty: assetListAsset.counterparty,
  };
}
