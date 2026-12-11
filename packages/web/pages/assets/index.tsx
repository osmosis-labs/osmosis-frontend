import { dehydrate, QueryClient } from "@tanstack/react-query";
import { getQueryKey } from "@trpc/react-query";
import type { GetStaticProps, NextPage } from "next";

import { AssetsInfoTable } from "~/components/table/asset-info";
import { api } from "~/utils/trpc";

const Assets: NextPage = () => {
  return (
    <main className="mx-auto max-w-container p-8 pt-4 md:p-4">
      <AssetsInfoTable tableTopPadding={16} />
    </main>
  );
};

const ISR_PREFETCH_TIMEOUT_MS = 3_000;

export const getStaticProps: GetStaticProps = async () => {
  try {
    const [
      {
        getAsset,
        getAssetWithUserBalance,
        getCategoryImageSamples,
        getMarketAsset,
        superjson,
      },
      { timeout },
      { AssetLists },
      { ChainList },
    ] = await Promise.all([
      import("@osmosis-labs/server"),
      import("@osmosis-labs/utils"),
      import("~/config/generated/asset-lists"),
      import("~/config/generated/chain-list"),
    ]);

    const [categorySamples, osmo] = await Promise.all([
      Promise.resolve(
        getCategoryImageSamples({
          assetLists: AssetLists,
          chainList: ChainList,
        })
      ),
      timeout(
        async () => {
          const asset = getAsset({
            assetLists: AssetLists,
            anyDenom: "OSMO",
          });
          const userAsset = await getAssetWithUserBalance({
            assetLists: AssetLists,
            chainList: ChainList,
            asset,
          });
          const marketAsset = await getMarketAsset({
            assetLists: AssetLists,
            chainList: ChainList,
            includeTotalSupply: true,
            asset: userAsset,
          });
          return { ...userAsset, ...marketAsset };
        },
        ISR_PREFETCH_TIMEOUT_MS,
        "assetsIsrOsmoMarketAsset"
      )().catch(() => undefined),
    ]);

    const queryClient = new QueryClient();
    queryClient.setQueryData(
      getQueryKey(api.edge.assets.getCategorySamples, undefined, "query"),
      categorySamples
    );
    if (osmo) {
      queryClient.setQueryData(
        getQueryKey(
          api.edge.assets.getMarketAsset,
          { findMinDenomOrSymbol: "OSMO" },
          "query"
        ),
        osmo
      );
    }

    return {
      props: {
        trpcState: superjson.serialize(dehydrate(queryClient)),
      },
      revalidate: 60,
    };
  } catch {
    return {
      props: {},
      revalidate: 60,
    };
  }
};

export default Assets;
