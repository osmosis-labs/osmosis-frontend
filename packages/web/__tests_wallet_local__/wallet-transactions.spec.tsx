import { readFileSync } from "node:fs";

import { Secp256k1HdWallet } from "@cosmjs/amino";
import { toBase64 } from "@cosmjs/encoding";
import { DirectSecp256k1HdWallet } from "@cosmjs/proto-signing";
import {
  ChainWalletBase,
  MainWalletBase,
  type Wallet,
  type WalletClient,
} from "@cosmos-kit/core";
import { PrivKeySecp256k1 } from "@keplr-wallet/crypto/build/key";
import { BigDec } from "@osmosis-labs/math";
import {
  type DeliverTxResponse,
  makeAddAuthenticatorMsg,
  makeRemoveAuthenticatorMsg,
  makeSwapExactAmountInMsg,
  prepareCollectAllPositionsRewardsMsgs,
  prepareCreateBalancerPoolMsg,
  prepareCreateConcentratedLiquidityPositionMsg,
  prepareCreateConcentratedPoolMsg,
  prepareExitPoolMsg,
  prepareJoinPoolMsg,
  prepareWithdrawConcentratedLiquidityPositionMsg,
  type WalletTxTransport,
} from "@osmosis-labs/tx";
import { CoinPretty, Dec, Int } from "@osmosis-labs/unit";
import { ApiClientError } from "@osmosis-labs/utils";
import { act, renderHook } from "@testing-library/react";
import { createElement, type PropsWithChildren } from "react";
import WebSocket from "ws";

import { ChainList } from "~/config/generated/chain-list";
import { withCosmosKitFields } from "~/config/keplr-chain";
import { getAuthenticatorIdFromTx } from "~/hooks/mutations/one-click-trading/use-create-one-click-trading-session";
import { useWallet } from "~/hooks/use-wallet";
import { broadcastTransactionHandler as broadcastHandler } from "~/server/api-handlers/broadcast-transaction";
import { estimateGasFeeHandler as estimateHandler } from "~/server/api-handlers/estimate-gas-fee";
import { simulatePositionMigrationHandler as migrationHandler } from "~/server/api-handlers/simulate-position-migration";
import { storeContext } from "~/stores";
import type { RootStore } from "~/stores/root";
import { WalletRuntime } from "~/stores/wallet-runtime";

jest.mock("~/config/generated/chain-list", () => {
  const original = jest.requireActual("~/config/generated/chain-list");
  const fixture = JSON.parse(
    require("node:fs").readFileSync(
      process.env.WALLET_LOCAL_CHAIN_FIXTURE!,
      "utf8"
    )
  );
  const osmosis = original.ChainList.find(
    (chain: { chain_name: string }) => chain.chain_name === "osmosis"
  );
  return {
    ChainList: [
      {
        ...osmosis,
        chain_id: fixture.chainId,
        apis: {
          rpc: [{ address: "http://127.0.0.1:1" }, { address: fixture.rpc }],
          rest: [{ address: "http://127.0.0.1:1" }, { address: fixture.rest }],
        },
      },
    ],
  };
});

jest.mock("~/config/generated/asset-lists", () => {
  const original = jest.requireActual("~/config/generated/asset-lists");
  const fixture = JSON.parse(
    require("node:fs").readFileSync(
      process.env.WALLET_LOCAL_CHAIN_FIXTURE!,
      "utf8"
    )
  );
  return {
    AssetLists: original.AssetLists.filter(
      (list: { chain_name: string }) => list.chain_name === "osmosis"
    ).map((list: object) => ({ ...list, chain_id: fixture.chainId })),
  };
});

// The browser chain config (`~/config/chain`) and wallet runtime read the
// client lists, so they need the same local-chain overrides as the server lists.
jest.mock("~/config/generated/client-chain-list", () => {
  const original = jest.requireActual("~/config/generated/client-chain-list");
  const fixture = JSON.parse(
    require("node:fs").readFileSync(
      process.env.WALLET_LOCAL_CHAIN_FIXTURE!,
      "utf8"
    )
  );
  const osmosis = original.ClientChainList.find(
    (chain: { chain_name: string }) => chain.chain_name === "osmosis"
  );
  return {
    ClientChainList: [
      {
        ...osmosis,
        chain_id: fixture.chainId,
        apis: {
          rpc: [{ address: "http://127.0.0.1:1" }, { address: fixture.rpc }],
          rest: [{ address: "http://127.0.0.1:1" }, { address: fixture.rest }],
        },
      },
    ],
  };
});

jest.mock("~/config/generated/client-asset-lists", () => {
  const original = jest.requireActual("~/config/generated/client-asset-lists");
  const fixture = JSON.parse(
    require("node:fs").readFileSync(
      process.env.WALLET_LOCAL_CHAIN_FIXTURE!,
      "utf8"
    )
  );
  return {
    ClientAssetLists: original.ClientAssetLists.filter(
      (list: { chain_name: string }) => list.chain_name === "osmosis"
    ).map((list: object) => ({ ...list, chain_id: fixture.chainId })),
  };
});

const fixture = JSON.parse(
  readFileSync(process.env.WALLET_LOCAL_CHAIN_FIXTURE!, "utf8")
) as {
  chainId: string;
  rpc: string;
  rest: string;
  accounts: Record<"amino" | "direct", { address: string; mnemonic: string }>;
};
const osmo = { coinDenom: "OSMO", coinMinimalDenom: "uosmo", coinDecimals: 6 };
const ion = { coinDenom: "ION", coinMinimalDenom: "uion", coinDecimals: 6 };

const transport: WalletTxTransport = {
  get: async <T,>(url: string) => {
    const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    if (!response.ok && response.status !== 404)
      throw new Error(`Account query failed: ${response.status}`);
    return { data: (await response.json()) as T };
  },
  post: async <T,>(_url: string, data: unknown) => {
    const response = await broadcastHandler(
      new Request("http://wallet-ci/api/broadcast-transaction", {
        method: "POST",
        body: JSON.stringify(data),
      })
    );
    if (!response.ok)
      throw new Error(`Broadcast handler failed: ${await response.text()}`);
    return { data: (await response.json()) as T };
  },
  request: async <T,>(
    url: string,
    options: { data: Record<string, unknown> }
  ) => {
    const handler =
      url === "/api/estimate-gas-fee" ? estimateHandler : migrationHandler;
    const response = await handler(
      new Request(`http://wallet-ci${url}`, {
        method: "POST",
        body: JSON.stringify(options.data),
      })
    );
    const status = response.status;
    const data: unknown = await response.json();
    if (status >= 400)
      throw new ApiClientError({
        message: `Handler returned ${status}`,
        data,
        response: new Response(JSON.stringify(data), { status }),
      });
    return data as T;
  },
};

class FixtureWallet extends MainWalletBase {
  constructor(
    info: Wallet,
    private readonly signer: Secp256k1HdWallet | DirectSecp256k1HdWallet
  ) {
    super(info, ChainWalletBase);
  }
  async initClient() {
    this.initingClient();
    const [account] = await this.signer.getAccounts();
    const client = {
      enable: async () => {},
      addChain: async () => {},
      getSimpleAccount: async (chainId: string) => ({
        namespace: "cosmos",
        chainId,
        address: account.address,
        username: "fixture",
      }),
      getAccount: async () => ({ ...account, username: "fixture" }),
      getOfflineSigner: () => this.signer,
      ...("signAmino" in this.signer
        ? {
            signAmino: async (
              _chain: string,
              address: string,
              doc: Parameters<Secp256k1HdWallet["signAmino"]>[1]
            ) => (this.signer as Secp256k1HdWallet).signAmino(address, doc),
          }
        : {}),
    } as WalletClient;
    this.initClientDone(client);
  }
}

const poolIdFrom = (tx: DeliverTxResponse) => {
  const value = tx.events
    ?.find((event) => event.type === "pool_created")
    ?.attributes.find(({ key }) => key === "pool_id")?.value;
  if (!value) throw new Error(`No pool id in ${JSON.stringify(tx.events)}`);
  return value;
};

const allModes = ["amino", "direct"] as const;
const selectedMode = process.env.WALLET_LOCAL_CHAIN_MODE;
if (
  selectedMode !== undefined &&
  selectedMode !== "amino" &&
  selectedMode !== "direct"
) {
  throw new Error(
    `Invalid WALLET_LOCAL_CHAIN_MODE "${selectedMode}" (expected "amino" or "direct")`
  );
}
const modes = selectedMode ? ([selectedMode] as const) : allModes;

it.each(modes)(
  "estimates, signs and includes %s swaps and liquidity operations through useWallet",
  async (mode) => {
    const signer = await (
      mode === "amino" ? Secp256k1HdWallet : DirectSecp256k1HdWallet
    ).fromMnemonic(fixture.accounts[mode].mnemonic, { prefix: "osmo" });
    const info: Wallet = {
      name: `fixture-${mode}`,
      prettyName: "Local fixture",
      mode: "extension",
      mobileDisabled: true,
    };
    const runtime = new WalletRuntime(
      {
        chains: ChainList.map(withCosmosKitFields),
        osmosisChainId: fixture.chainId,
        assets: [],
        wallets: [new FixtureWallet(info, signer)],
      },
      { wsObject: WebSocket as unknown as typeof globalThis.WebSocket },
      transport
    );

    const wrapper = ({ children }: PropsWithChildren) =>
      createElement(
        storeContext.Provider,
        { value: { walletRuntime: runtime } as RootStore },
        children
      );
    const hook = renderHook(() => useWallet(fixture.chainId), { wrapper });
    const send = async (
      ...args: Parameters<typeof hook.result.current.signAndBroadcast>
    ) => {
      let included: DeliverTxResponse | undefined;
      await act(async () => {
        await hook.result.current.signAndBroadcast(
          args[0],
          args[1],
          args[2],
          args[3],
          { ...args[4], preferNoSetFee: true },
          {
            onFulfill: (tx) => {
              included = tx;
            },
          }
        );
      });
      expect(included?.code).toBe(0);
      expect(Number(included?.height)).toBeGreaterThan(0);
      const deadline = Date.now() + 10_000;
      let indexed: { tx_result: { code: number } } | undefined;
      while (Date.now() < deadline) {
        const response = await fetch(
          `${fixture.rpc}/tx?hash=0x${included!.transactionHash}`,
          { signal: AbortSignal.timeout(1_000) }
        );
        indexed = (await response.json()).result;
        if (indexed) break;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      expect(indexed?.tx_result.code).toBe(0);
      expect(hook.result.current.txTypeInProgress).toBe("");
      return included!;
    };
    try {
      await act(async () => {
        await runtime.mount();
        await hook.result.current.connect(info.name, true);
      });
      expect(hook.result.current.address).toBe(fixture.accounts[mode].address);
      const context = {
        ...hook.result.current.transactionContext,
        findCurrency: (denom: string) =>
          [osmo, ion].find((currency) => currency.coinMinimalDenom === denom),
      };
      const created = await send(
        ...(await prepareCreateBalancerPoolMsg(context, "0.3", [
          { weight: "1", token: { currency: osmo, amount: "100" } },
          { weight: "1", token: { currency: ion, amount: "100" } },
        ]))
      );
      const poolId = poolIdFrom(created);
      const swap = await makeSwapExactAmountInMsg({
        userOsmoAddress: context.address,
        pools: [{ id: poolId, tokenOutDenom: "uion" }],
        tokenIn: { coinMinimalDenom: "uosmo", amount: "1000000" },
        tokenOutMinAmount: "1",
      });
      const estimated = await hook.result.current.estimateFee({
        messages: [swap],
        signOptions: { preferNoSetFee: true },
      });
      expect(Number(estimated.gas)).toBeGreaterThan(0);
      await send("swap", [swap], "local-chain swap", estimated, {
        preferNoSetFee: true,
      });
      // Exercise the SDK's native session-key authenticator without an
      // external spend-limit contract deployment in this isolated chain.
      const sessionKey = PrivKeySecp256k1.generateRandomKey();
      const added = await send("addOrRemoveAuthenticators", [
        await makeAddAuthenticatorMsg({
          sender: context.address,
          authenticatorType: "SignatureVerification",
          data: sessionKey.getPubKey().toBytes(),
        }),
      ]);
      const authenticatorId = await getAuthenticatorIdFromTx({
        events: added.events,
        userOsmoAddress: context.address,
        publicKey: toBase64(sessionKey.getPubKey().toBytes()),
        fallbackGetAuthenticatorId: async () => {
          throw new Error("Authenticator id missing from included transaction");
        },
      });
      await act(async () => {
        await hook.result.current.setOneClickTradingInfo({
          authenticatorId,
          publicKey: toBase64(sessionKey.getPubKey().toBytes()),
          sessionKey: toBase64(sessionKey.toBytes()),
          userOsmoAddress: context.address,
          allowedMessages: [swap.typeUrl],
          sessionPeriod: {
            end: (BigInt(Date.now() + 3600000) * BigInt(1000000)).toString(),
          },
          sessionStartedAtUnix: Math.floor(Date.now() / 1000),
          networkFeeLimit: "5000000",
          spendLimit: { amount: "10", decimals: 6 },
          humanizedSessionPeriod: "1hour",
          hasSeenExpiryToast: false,
        });
        await hook.result.current.setShouldUseOneClickTrading({
          nextValue: true,
        });
      });
      const signWithWallet = jest
        .spyOn(signer as any, mode === "amino" ? "signAmino" : "signDirect")
        .mockImplementation(() => {
          throw new Error("Session transaction prompted the wallet");
        });
      try {
        await send("swap", [swap], "session-signed swap", undefined, {
          useOneClickTrading: true,
        });
        expect(signWithWallet).not.toHaveBeenCalled();
      } finally {
        signWithWallet.mockRestore();
      }
      await send("addOrRemoveAuthenticators", [
        await makeRemoveAuthenticatorMsg({
          id: BigInt(authenticatorId),
          sender: context.address,
        }),
      ]);
      await act(async () => {
        await hook.result.current.setOneClickTradingInfo(undefined);
        await hook.result.current.setShouldUseOneClickTrading({
          nextValue: false,
        });
      });
      expect(
        await hook.result.current.shouldBeSignedWithOneClickTrading({
          messages: [swap],
        })
      ).toBe(false);
      const pool = await (
        await fetch(`${fixture.rest}/osmosis/gamm/v1beta1/pools/${poolId}`)
      ).json();
      const data = {
        id: poolId,
        type: "weighted" as const,
        totalShare: new CoinPretty(
          {
            coinDenom: "GAMM",
            coinMinimalDenom: `gamm/pool/${poolId}`,
            coinDecimals: 18,
          },
          new Int(pool.pool.total_shares.amount)
        ),
        assets: pool.pool.pool_assets.map((asset: any) => ({
          amount: new CoinPretty(
            [osmo, ion].find(
              (currency) => currency.coinMinimalDenom === asset.token.denom
            )!,
            new Int(asset.token.amount)
          ),
          weight: new Int(asset.weight),
        })),
        totalWeight: new Int(pool.pool.total_weight),
        swapFee: new Dec(pool.pool.pool_params.swap_fee),
      };
      await send(...(await prepareJoinPoolMsg(context, poolId, data, "1")));
      await send(
        ...(await prepareExitPoolMsg(
          context,
          poolId,
          "0.5",
          new Int(pool.pool.total_shares.amount),
          pool.pool.pool_assets.map((asset: any) => asset.token),
          new Dec("0")
        ))
      );
      const clPool = poolIdFrom(
        await send(
          ...(await prepareCreateConcentratedPoolMsg(
            context,
            "uion",
            "uosmo",
            100,
            0.003
          ))
        )
      );
      const positionTx = await send(
        ...(await prepareCreateConcentratedLiquidityPositionMsg(
          context,
          clPool,
          { tickSpacing: 100, currentSqrtPrice: new BigDec(0) },
          new Int(-108_000_000),
          new Int(342_000_000),
          { currency: ion, amount: "10" },
          { currency: osmo, amount: "10" }
        ))
      );
      const positionId = positionTx.events
        ?.find((event) => event.type === "create_position")
        ?.attributes.find(({ key }) => key === "position_id")?.value;
      expect(positionId).toBeDefined();
      await send(
        ...(await prepareCollectAllPositionsRewardsMsgs(
          context,
          [positionId!],
          []
        ))
      );
      const position = await (
        await fetch(
          `${fixture.rest}/osmosis/concentratedliquidity/v1beta1/position_by_id?position_id=${positionId}`
        )
      ).json();
      const withdrawal = await prepareWithdrawConcentratedLiquidityPositionMsg(
        context,
        positionId!,
        new Dec(position.position.position.liquidity)
      );
      const messages =
        typeof withdrawal[1] === "function"
          ? await withdrawal[1]()
          : withdrawal[1];
      const simulation = await hook.result.current.simulatePositionMigration({
        messages,
      });
      expect(simulation.gasUsed).toBeGreaterThan(0);
      expect(
        simulation.events.some(({ type }) => type === "withdraw_position")
      ).toBe(true);
      await send(...withdrawal);
    } finally {
      hook.unmount();
      await runtime.unmount();
      localStorage.clear();
    }
  }
);
