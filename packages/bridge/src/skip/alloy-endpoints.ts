import type { CosmosCounterparty, EVMCounterparty } from "@osmosis-labs/types";
import { NativeEVMTokenConstantAddress } from "@osmosis-labs/utils";

/**
 * A transfer endpoint for an alloy that none of its transmuter members lists
 * as a counterparty, but Skip can route (typically by swapping on the EVM
 * chain after the bridge leg). Offered only in `direction`, and route-checked
 * like any other family candidate before it is shown.
 */
interface AlloyTransferEndpoint {
  direction: "withdraw" | "deposit" | "both";
  counterparty: CosmosCounterparty | EVMCounterparty;
}

const evm = (
  chainName: string,
  chainId: number,
  address: string,
  symbol: string,
  decimals: number
): EVMCounterparty => ({
  chainType: "evm",
  chainName,
  chainId,
  address,
  sourceDenom: address === NativeEVMTokenConstantAddress ? "wei" : address,
  symbol,
  decimals,
});

/**
 * Extra Skip endpoints by alloyed denom. Seeded from a sweep of every alloy's
 * Skip routes (both directions, $50 and $500): each entry is a route that
 * worked when only non-member variants of the alloy named it.
 */
const ALLOY_TRANSFER_ENDPOINTS: Record<string, AlloyTransferEndpoint[]> = {
  // allUSDT
  "factory/osmo1em6xs47hd82806f5cxgyufguxrrc7l0aqx7nzzptjuqgswczk8csavdxek/alloyed/allUSDT":
    [
      {
        direction: "both",
        counterparty: {
          chainType: "cosmos",
          chainName: "kava",
          chainId: "kava_2222-10",
          sourceDenom: "erc20/tether/usdt",
          symbol: "USDT",
          decimals: 6,
        },
      },
      {
        direction: "withdraw",
        counterparty: evm(
          "optimism",
          10,
          "0x94b008aA00579c1307B0EF2c499aD98a8ce58e58",
          "USDT",
          6
        ),
      },
    ],
  // allETH: Skip swaps into ETH/WETH on the destination chain after the
  // Axelar leg; it has no route the other way.
  "factory/osmo1k6c8jln7ejuqwtqmay3yvzrg3kueaczl96pk067ldg8u835w0yhsw27twm/alloyed/allETH":
    [
      {
        direction: "withdraw",
        counterparty: evm(
          "base",
          8453,
          "0x4200000000000000000000000000000000000006",
          "WETH",
          18
        ),
      },
      {
        direction: "withdraw",
        counterparty: evm(
          "base",
          8453,
          NativeEVMTokenConstantAddress,
          "ETH",
          18
        ),
      },
      {
        direction: "withdraw",
        counterparty: evm(
          "polygon",
          137,
          "0x7ceB23fD6bC0adD59E62ac25578270cFf1b9f619",
          "WETH",
          18
        ),
      },
      {
        direction: "withdraw",
        counterparty: evm(
          "optimism",
          10,
          "0x4200000000000000000000000000000000000006",
          "WETH",
          18
        ),
      },
      {
        direction: "withdraw",
        counterparty: evm(
          "optimism",
          10,
          NativeEVMTokenConstantAddress,
          "ETH",
          18
        ),
      },
    ],
};

/**
 * The transmuter member to deliver an EVM deposit through when Skip has no
 * one-transaction route into the alloy itself, or only one over Axelar. The
 * quote then bridges into the member and swaps it into the alloy on arrival,
 * with both legs built by Skip (see `SkipBridgeProvider.getAlloyDepositRoute`).
 * Used only while Skip lacks a direct non-Axelar route, so a native route
 * replaces it without a code change.
 */
const ALLOY_DEPOSIT_INTERMEDIATES: Record<string, string> = {
  // allUSDC via USDC.inj: Skip's CCTP routes into Osmosis now mint on
  // Injective and forward over IBC, and Skip adds no swap after a CCTP leg.
  "factory/osmo147h5x9pcj7lm0cttlaefx6sqq5vdfnmwfcqxkmjd7exqm9gc7grqhr75m0/alloyed/allUSDC":
    "ibc/794C7D7F3B857713878A3A1927251FA6AC1EEE520424C1F6FAFE9BA26D476138",
};

/** The member an EVM deposit into the alloy is delivered through, if any. */
export function getAlloyDepositIntermediate(
  alloyedDenom: string
): string | undefined {
  return ALLOY_DEPOSIT_INTERMEDIATES[alloyedDenom];
}

/** The extra endpoint counterparties of an alloy offered in `direction`. */
export function getAlloyTransferEndpoints(
  alloyedDenom: string,
  direction: "deposit" | "withdraw"
): (CosmosCounterparty | EVMCounterparty)[] {
  return (ALLOY_TRANSFER_ENDPOINTS[alloyedDenom] ?? [])
    .filter((e) => e.direction === "both" || e.direction === direction)
    .map((e) => e.counterparty);
}
