import type { Asset, AssetList } from "@osmosis-labs/types";

import { getAssetFromAssetList, isSameVariant } from "../asset-utils";

function asset(id: string): Asset {
  return {
    name: id,
    chainName: "test",
    decimals: 6,
    isAlloyed: false,
    verified: true,
    preview: false,
    unstable: false,
    disabled: false,
    categories: [],
    transferMethods: [],
    relative_image_url: "",
    symbol: id,
    sourceDenom: "source-" + id,
    coinMinimalDenom: "denom-" + id,
    coingeckoId: "id-" + id,
    variantGroupKey: id,
    counterparty: [],
  };
}

it("selects the earliest flattened match for every pair of identifiers", () => {
  const first = asset("a");
  const second = asset("b");
  const duplicate = { ...first };
  const assetLists = [
    { assets: [first] },
    { assets: [second, duplicate] },
  ] as AssetList[];
  function fields(a: Asset) {
    return {
      symbol: a.symbol,
      coinGeckoId: a.coingeckoId,
      sourceDenom: a.sourceDenom,
      coinMinimalDenom: a.coinMinimalDenom,
    };
  }
  for (const [key, value] of Object.entries(fields(first))) {
    for (const [other, otherValue] of Object.entries(fields(second))) {
      if (key === other) continue;
      expect(
        getAssetFromAssetList({ assetLists, [key]: value, [other]: otherValue })
          ?.rawAsset
      ).toBe(first);
    }
  }
  expect(getAssetFromAssetList({ assetLists, symbol: "a" })?.rawAsset).toBe(
    first
  );
  expect(
    getAssetFromAssetList({ assetLists, symbol: "missing" })
  ).toBeUndefined();
  expect(getAssetFromAssetList({ assetLists })).toBeUndefined();
  assetLists.reverse();
  expect(getAssetFromAssetList({ assetLists, symbol: "a" })?.rawAsset).toBe(
    duplicate
  );
  assetLists[0].assets = [second];
  expect(getAssetFromAssetList({ assetLists, symbol: "a" })?.rawAsset).toBe(
    first
  );
  assetLists[0].assets.push(duplicate);
  expect(getAssetFromAssetList({ assetLists, symbol: "a" })?.rawAsset).toBe(
    duplicate
  );
});

it("indexes counterparties from all assets in the same variant group", () => {
  const first = asset("a");
  const variant: Asset = {
    ...asset("b"),
    variantGroupKey: first.variantGroupKey,
    counterparty: [
      {
        chainType: "evm",
        chainId: 1,
        chainName: "test",
        sourceDenom: "b",
        symbol: "b",
        decimals: 6,
        address: "0xAbC",
      },
    ],
  };
  const assetLists = [{ assets: [first, variant] }] as AssetList[];
  expect(isSameVariant(assetLists, "denom-a", "denom-b")).toBe(true);
  expect(isSameVariant(assetLists, "0xabc", "denom-a")).toBe(true);
  expect(isSameVariant(assetLists, "denom-a", "missing")).toBe(false);
});
