import { ApiClientError } from "@osmosis-labs/utils";

export interface ConcentratedPoolAccountPositionRecord {
  validator_address: string;
  position_id: string;
  lock_id: string;
  delegation_amount: {
    denom: string;
    amount: string;
  };
  equivalent_staked_amount: {
    amount: string;
    denom: string;
  } | null;
}

export type SuperfluidDelegationRecord = {
  delegator_address: string;
  validator_address: string;
  delegation_amount: {
    denom: string;
    amount: string;
  };
  /** OSMO equivalent staked amount. */
  equivalent_staked_amount: {
    amount: string;
    denom: string;
  };
};

/** Once the chain drops the superfluid module its REST routes return 404 or
 *  501 from every node, so there is no point trying the other endpoints. */
export const isSuperfluidRouteGone = (error: unknown) =>
  error instanceof ApiClientError &&
  (error.status === 404 || error.status === 501);
