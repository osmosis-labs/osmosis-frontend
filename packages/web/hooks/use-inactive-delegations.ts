import { Int } from "@osmosis-labs/unit";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";

import {
  getInactiveDelegations,
  getStakeToEnterActiveSet,
  InactiveDelegation,
} from "~/utils/inactive-delegations";
import { useTRPC } from "~/utils/trpc";

import { useWallet } from "./use-wallet";

/**
 * The connected wallet's delegations to validators outside the active set,
 * which have stopped earning rewards. Empty while disabled, no wallet is
 * connected, or either query hasn't loaded, so callers never act on partial
 * data.
 */
export function useInactiveDelegations({
  enabled = true,
}: { enabled?: boolean } = {}): {
  inactiveDelegations: InactiveDelegation[];
  isLoaded: boolean;
} {
  const api = useTRPC();
  const { address: walletAddress } = useWallet();
  // an empty address never fetches, so nothing loads while disabled
  const address = enabled ? (walletAddress ?? "") : "";

  const { data: delegations } = useQuery(
    api.edge.staking.getUserDelegations.queryOptions(
      { userOsmoAddress: address },
      { enabled: Boolean(address) }
    )
  );
  const { data: validators } = useQuery(
    api.edge.staking.getUserDelegatorValidators.queryOptions(
      { userOsmoAddress: address },
      { enabled: Boolean(address) }
    )
  );

  const isLoaded =
    address.length > 0 && Boolean(delegations) && Boolean(validators);

  const inactiveDelegations = useMemo(
    () =>
      isLoaded && delegations && validators
        ? getInactiveDelegations(delegations, validators)
        : [],
    [isLoaded, delegations, validators]
  );

  return { inactiveDelegations, isLoaded };
}

/**
 * Returns the stake (minimal units) a validator outside the active set needs to
 * rank back into it, or undefined until the bonded validators and staking
 * params have loaded.
 */
export function useStakeToEnterActiveSet(): (
  validatorTokens: Int
) => Int | undefined {
  const api = useTRPC();
  const { data: bondedValidators } = useQuery(
    api.edge.staking.getValidators.queryOptions({
      status: "Bonded",
    })
  );
  const { data: stakingParams } = useQuery(
    api.edge.staking.getStakingParams.queryOptions()
  );

  const maxValidators = stakingParams?.maxValidators;
  const isLoaded = Boolean(bondedValidators) && maxValidators !== undefined;

  const bondedTokens = useMemo(
    () => (bondedValidators ?? []).map(({ tokens }) => new Int(tokens)),
    [bondedValidators]
  );

  return useCallback(
    (validatorTokens: Int) =>
      isLoaded && maxValidators !== undefined
        ? getStakeToEnterActiveSet(validatorTokens, bondedTokens, maxValidators)
        : undefined,
    [isLoaded, bondedTokens, maxValidators]
  );
}
