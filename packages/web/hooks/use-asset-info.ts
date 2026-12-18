import { useQuery } from "@tanstack/react-query";
import { useRouter } from "next/router";
import { useMemo } from "react";

import { COINGECKO_PUBLIC_URL, TWITTER_PUBLIC_URL } from "~/config";
import { useCurrentLanguage } from "~/hooks/user-settings";
import { useTRPC } from "~/utils/trpc";

export const useAssetInfo = () => {
  const api = useTRPC();
  const language = useCurrentLanguage();
  const router = useRouter();
  const denom = (router.query.denom as string[]).join("/");

  const { data: asset, isLoading } = useQuery(
    api.edge.assets.getUserAsset.queryOptions(
      {
        findMinDenomOrSymbol: denom,
      },
      {
        refetchOnMount: false,
        refetchOnWindowFocus: false,
      }
    )
  );

  const { data: details } = useQuery(
    api.local.cms.getTokenInfos.queryOptions(
      {
        coinMinimalDenom: asset?.coinMinimalDenom ?? "",
      },
      {
        refetchOnMount: false,
        refetchOnWindowFocus: false,
        enabled: !!asset?.coinMinimalDenom,
      }
    )
  );

  const description = useMemo(() => {
    return details ? details.description?.[language] : undefined;
  }, [language, details]);

  const coinGeckoId = useMemo(
    () => (details?.coingeckoID ? details?.coingeckoID : asset?.coinGeckoId),
    [details?.coingeckoID, asset]
  );

  const { data: coingeckoCoin, isLoading: isLoadingCoingeckoCoin } = useQuery(
    api.edge.assets.getCoingeckoCoin.queryOptions(
      { coinGeckoId: coinGeckoId! },
      {
        enabled: coinGeckoId !== undefined,
      }
    )
  );

  const twitterUrl = useMemo(() => {
    if (details?.twitterURL) {
      return details.twitterURL;
    }

    if (coingeckoCoin?.links?.twitter_screen_name) {
      return `${TWITTER_PUBLIC_URL}/${coingeckoCoin.links.twitter_screen_name}`;
    }
  }, [coingeckoCoin?.links?.twitter_screen_name, details?.twitterURL]);

  const websiteURL = useMemo(() => {
    if (details?.websiteURL) {
      return details.websiteURL;
    }

    if (
      coingeckoCoin?.links?.homepage &&
      coingeckoCoin.links.homepage.length > 0
    ) {
      return coingeckoCoin.links.homepage.filter((link) => link.length > 0)[0];
    }
  }, [coingeckoCoin, details]);

  const coingeckoURL = useMemo(() => {
    if (coinGeckoId) {
      return `${COINGECKO_PUBLIC_URL}/en/coins/${coinGeckoId}`;
    }
  }, [coinGeckoId]);

  const telegramURL = useMemo(() => {
    return details?.telegramURL;
  }, [details?.telegramURL]);

  const discordURL = useMemo(() => {
    return details?.discordURL;
  }, [details?.discordURL]);

  const githubURL = useMemo(() => {
    return details?.githubURL;
  }, [details?.githubURL]);

  const mediumURL = useMemo(() => {
    return details?.mediumURL;
  }, [details?.mediumURL]);

  const title = useMemo(() => {
    if (details) {
      return details.name;
    }

    return asset?.coinName;
  }, [details, asset]);

  return {
    title,
    details,
    twitterUrl,
    websiteURL,
    telegramURL,
    discordURL,
    githubURL,
    mediumURL,
    coingeckoURL,
    coinGeckoId,
    asset: asset!,
    isAssetLoading: isLoading,
    denom,
    description,
    coingeckoCoin,
    isLoadingCoingeckoCoin,
  };
};
