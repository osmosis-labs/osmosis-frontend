import { isCosmosAddressValid, isNil } from "@osmosis-labs/utils";
import { useQuery } from "@tanstack/react-query";
import { useLocalStorage } from "react-use";

import { useTRPC } from "~/utils/trpc";

export const usePreviousConnectedCosmosAccount = () => {
  const api = useTRPC();
  const [previousConnectedCosmosAccount, setPreviousConnectedCosmosAccount] =
    useLocalStorage<string>("previous-connected-cosmos-account");

  const { data, isLoading: areLoadingBalances } = useQuery(
    api.local.balances.getUserBalances.queryOptions(
      {
        bech32Address: previousConnectedCosmosAccount!,
      },
      {
        enabled:
          !isNil(previousConnectedCosmosAccount) &&
          isCosmosAddressValid({
            address: previousConnectedCosmosAccount,
            bech32Prefix: "osmo",
          }),
      }
    )
  );

  return {
    previousConnectedCosmosAccount,
    setPreviousConnectedCosmosAccount,
    areLoadingBalances,
    hasFunds: areLoadingBalances
      ? false
      : !isNil(data) &&
        data.length > 0 &&
        data.some(({ amount }) => amount !== "0"),
  };
};
