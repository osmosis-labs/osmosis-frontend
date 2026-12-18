import { useQuery } from "@tanstack/react-query";

import { useTRPC } from "~/utils/trpc";

export const useIsCosmosNewAccount = ({
  address,
}: {
  address: string | undefined;
}) => {
  const api = useTRPC();
  const { data, isLoading: areLoadingBalances } = useQuery(
    api.local.balances.getUserBalances.queryOptions(
      {
        bech32Address: address!,
      },
      {
        enabled: !!address,
      }
    )
  );

  return {
    isNewAccount: areLoadingBalances
      ? true
      : !data ||
        data.length === 0 ||
        !data.some(({ amount }) => amount !== "0"),
  };
};
