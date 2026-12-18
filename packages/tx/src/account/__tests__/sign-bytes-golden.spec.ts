import { serializeSignDoc } from "@cosmjs/amino";
import { toBase64, toHex } from "@cosmjs/encoding";
import {
  type EncodeObject,
  encodePubkey,
  makeAuthInfoBytes,
  makeSignBytes,
  makeSignDoc,
  Registry,
} from "@cosmjs/proto-signing";
import { AminoTypes } from "@cosmjs/stargate";
import {
  cosmos,
  cosmosProtoRegistry,
  cosmwasm,
  cosmwasmProtoRegistry,
  ibc,
  ibcProtoRegistry,
  osmosis,
  osmosisProtoRegistry,
} from "@osmosis-labs/proto-codecs";

import { getAminoConverters } from "../amino-converters";
import { makeSignDocAmino } from "../utils";

/**
 * Golden sign bytes for the messages the frontend sends. The snapshot was
 * recorded before a dependency upgrade (cosmjs, cosmjs-types, codegen); a diff
 * here means wallets would be asked to sign different bytes, so treat any
 * snapshot change as a signing change and not as a routine update.
 */
const sender = "osmo1qyqszqgpqyqszqgpqyqszqgpqyqszqgpjnp7du";
const validator = "osmovaloper1qyqszqgpqyqszqgpqyqszqgpqyqszqgp3jd3m4";
const chainId = "osmosis-1";
// Above Number.MAX_SAFE_INTEGER to pin the uint64 path.
const accountNumber = "10937563465699879211";
const sequence = 42;
const fee = {
  amount: [{ denom: "uosmo", amount: "12500" }],
  gas: "500000",
};
const pubkeyBytes = Uint8Array.from([
  2,
  ...Array.from({ length: 32 }, (_, i) => i + 1),
]);

function messages(): [string, EncodeObject][] {
  const coin = (denom: string, amount: string) => ({ denom, amount });
  const pm = osmosis.poolmanager.v1beta1.MessageComposer.withTypeUrl;
  const cl = osmosis.concentratedliquidity.v1beta1.MessageComposer.withTypeUrl;
  const gamm = osmosis.gamm.v1beta1.MessageComposer.withTypeUrl;
  const sf = osmosis.superfluid.MessageComposer.withTypeUrl;
  const lockup = osmosis.lockup.MessageComposer.withTypeUrl;
  const valset = osmosis.valsetpref.v1beta1.MessageComposer.withTypeUrl;
  const sa = osmosis.smartaccount.v1beta1.MessageComposer.withTypeUrl;

  return [
    [
      "bank send",
      cosmos.bank.v1beta1.MessageComposer.withTypeUrl.send({
        fromAddress: sender,
        toAddress: "osmo1zg69v7ys40x77y352eufp27daufrg4ncnjqz7q",
        amount: [coin("uosmo", "1000000"), coin("ibc/ABC", "7")],
      }),
    ],
    [
      "ibc transfer",
      ibc.applications.transfer.v1.MessageComposer.withTypeUrl.transfer({
        sourcePort: "transfer",
        sourceChannel: "channel-0",
        token: coin("uosmo", "123456"),
        sender,
        receiver: "cosmos1qyqszqgpqyqszqgpqyqszqgpqyqszqgpjnp7du",
        timeoutHeight: { revisionNumber: BigInt(4), revisionHeight: BigInt(0) },
        timeoutTimestamp: BigInt("1734480000000000000"),
        memo: '{"wasm":{"contract":"osmo1x"}}',
      }),
    ],
    [
      "staking delegate",
      cosmos.staking.v1beta1.MessageComposer.withTypeUrl.delegate({
        delegatorAddress: sender,
        validatorAddress: validator,
        amount: coin("uosmo", "5000000"),
      }),
    ],
    [
      "staking redelegate",
      cosmos.staking.v1beta1.MessageComposer.withTypeUrl.beginRedelegate({
        delegatorAddress: sender,
        validatorSrcAddress: validator,
        validatorDstAddress: validator,
        amount: coin("uosmo", "5000000"),
      }),
    ],
    [
      "wasm execute",
      cosmwasm.wasm.v1.MessageComposer.withTypeUrl.executeContract({
        sender,
        contract: "osmo1contract",
        msg: new TextEncoder().encode('{"swap":{"min":"1"}}'),
        funds: [coin("uosmo", "10")],
      }),
    ],
    [
      "swap exact in",
      pm.swapExactAmountIn({
        sender,
        routes: [
          { poolId: BigInt(1), tokenOutDenom: "ibc/USDC" },
          { poolId: BigInt(1464), tokenOutDenom: "uion" },
        ],
        tokenIn: coin("uosmo", "1000000"),
        tokenOutMinAmount: "998",
      }),
    ],
    [
      "swap exact out",
      pm.swapExactAmountOut({
        sender,
        routes: [{ poolId: BigInt(1263), tokenInDenom: "uosmo" }],
        tokenInMaxAmount: "1000000",
        tokenOut: coin("ibc/USDC", "1000"),
      }),
    ],
    [
      "split route swap exact in",
      pm.splitRouteSwapExactAmountIn({
        sender,
        routes: [
          {
            pools: [{ poolId: BigInt(1), tokenOutDenom: "ibc/USDC" }],
            tokenInAmount: "600",
          },
          {
            pools: [
              { poolId: BigInt(712), tokenOutDenom: "uion" },
              { poolId: BigInt(2), tokenOutDenom: "ibc/USDC" },
            ],
            tokenInAmount: "400",
          },
        ],
        tokenInDenom: "uosmo",
        tokenOutMinAmount: "990",
      }),
    ],
    [
      "split route swap exact out",
      pm.splitRouteSwapExactAmountOut({
        sender,
        routes: [
          {
            pools: [{ poolId: BigInt(1), tokenInDenom: "uosmo" }],
            tokenOutAmount: "100",
          },
        ],
        tokenOutDenom: "ibc/USDC",
        tokenInMaxAmount: "200",
      }),
    ],
    [
      "gamm join pool",
      gamm.joinPool({
        sender,
        poolId: BigInt(1),
        shareOutAmount: "100000000000000000000",
        tokenInMaxs: [coin("ibc/ATOM", "10"), coin("uosmo", "20")],
      }),
    ],
    [
      "gamm join swap extern",
      gamm.joinSwapExternAmountIn({
        sender,
        poolId: BigInt(1),
        tokenIn: coin("uosmo", "20"),
        shareOutMinAmount: "1",
      }),
    ],
    [
      "gamm exit pool",
      gamm.exitPool({
        sender,
        poolId: BigInt(1),
        shareInAmount: "100000000000000000000",
        tokenOutMins: [],
      }),
    ],
    [
      "cl create position",
      cl.createPosition({
        poolId: BigInt(1066),
        sender,
        lowerTick: BigInt(-108000000),
        upperTick: BigInt(342000000),
        tokensProvided: [coin("ibc/USDC", "1000"), coin("uosmo", "2000")],
        tokenMinAmount0: "0",
        tokenMinAmount1: "0",
      }),
    ],
    [
      "cl add to position",
      cl.addToPosition({
        positionId: BigInt(77),
        sender,
        amount0: "1000",
        amount1: "2000",
        tokenMinAmount0: "990",
        tokenMinAmount1: "1980",
      }),
    ],
    [
      "cl withdraw position",
      cl.withdrawPosition({
        positionId: BigInt(77),
        sender,
        liquidityAmount: "1517882343.751510418088349649",
      }),
    ],
    [
      "cl collect rewards",
      cl.collectSpreadRewards({
        positionIds: [BigInt(1), BigInt(2)],
        sender,
      }),
    ],
    [
      "cl collect incentives",
      cl.collectIncentives({
        positionIds: [BigInt(3)],
        sender,
      }),
    ],
    [
      "lock tokens",
      lockup.lockTokens({
        owner: sender,
        duration: { seconds: BigInt(1209600), nanos: 0 },
        coins: [coin("gamm/pool/1", "1000")],
      }),
    ],
    [
      "begin unlocking (all coins)",
      lockup.beginUnlocking({ owner: sender, ID: BigInt(9), coins: [] }),
    ],
    [
      "superfluid delegate",
      sf.superfluidDelegate({
        sender,
        lockId: BigInt(9),
        valAddr: validator,
      }),
    ],
    [
      "lock and superfluid delegate",
      sf.lockAndSuperfluidDelegate({
        sender,
        coins: [coin("gamm/pool/1", "1000")],
        valAddr: validator,
      }),
    ],
    [
      "superfluid undelegate",
      sf.superfluidUndelegate({ sender, lockId: BigInt(9) }),
    ],
    [
      "valset delegate",
      valset.delegateToValidatorSet({
        delegator: sender,
        coin: coin("uosmo", "1000"),
      }),
    ],
    [
      "valset set preference",
      valset.setValidatorSetPreference({
        delegator: sender,
        preferences: [
          { valOperAddress: validator, weight: "0.500000000000000000" },
          { valOperAddress: validator, weight: "0.5" },
        ],
      }),
    ],
    [
      "smart account add authenticator",
      sa.addAuthenticator({
        sender,
        authenticatorType: "AllOf",
        data: new TextEncoder().encode('[{"type":"SignatureVerification"}]'),
      }),
    ],
    [
      "smart account remove authenticator",
      sa.removeAuthenticator({ sender, id: BigInt(3) }),
    ],
  ];
}

describe("golden sign bytes", () => {
  let registry: Registry;
  let aminoTypes: AminoTypes;

  beforeAll(async () => {
    registry = new Registry([
      ...cosmwasmProtoRegistry,
      ...cosmosProtoRegistry,
      ...ibcProtoRegistry,
      ...osmosisProtoRegistry,
    ]);
    aminoTypes = new AminoTypes(await getAminoConverters());
  });

  it.each(messages())("%s", async (_name, msg) => {
    // Direct: what signDirect sees.
    const bodyBytes = registry.encode({
      typeUrl: "/cosmos.tx.v1beta1.TxBody",
      value: {
        messages: [msg],
        memo: "golden",
        timeoutHeight: BigInt(123456),
      },
    });
    const pubkey = encodePubkey({
      type: "tendermint/PubKeySecp256k1",
      value: toBase64(pubkeyBytes),
    });
    const authInfoBytes = makeAuthInfoBytes(
      [{ pubkey, sequence }],
      fee.amount,
      Number(fee.gas),
      undefined,
      undefined
    );
    const direct = toHex(
      makeSignBytes(
        makeSignDoc(
          bodyBytes,
          authInfoBytes,
          chainId,
          accountNumber as unknown as number
        )
      )
    );

    // Amino: mirrors the client's normalize (encode/decode) then toAmino.
    const normalized = {
      typeUrl: msg.typeUrl,
      value: registry.decode({
        typeUrl: msg.typeUrl,
        value: registry.encode(msg),
      }),
    };
    const aminoMsg = aminoTypes.toAmino(normalized);
    const aminoDoc = await makeSignDocAmino(
      [aminoMsg],
      fee,
      chainId,
      "golden",
      accountNumber,
      sequence,
      BigInt(123456)
    );
    const amino = new TextDecoder().decode(serializeSignDoc(aminoDoc));

    // Amino round trip must re-encode to the same proto bytes, otherwise the
    // broadcast body would not match what the wallet signed.
    const roundTrip = toHex(registry.encode(aminoTypes.fromAmino(aminoMsg)));

    expect({ direct, amino, roundTrip }).toMatchSnapshot();
    expect(roundTrip).toBe(toHex(registry.encode(normalized)));
  });
});
