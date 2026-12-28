import { toBase64 } from "@cosmjs/encoding";
import { PrivKeySecp256k1 } from "@keplr-wallet/crypto/build/key";
import type { DeliverTxResponse } from "@osmosis-labs/tx";
import {
  makeAddAuthenticatorMsg,
  makeRemoveAuthenticatorMsg,
} from "@osmosis-labs/tx";
import {
  AuthenticatorType,
  AvailableOneClickTradingMessages,
  CosmwasmAuthenticatorV1,
  OneClickTradingResetPeriods,
  OneClickTradingTimeLimit,
  OneClickTradingTransactionParams,
  ParsedAuthenticator,
} from "@osmosis-labs/types";
import { Dec, DecUtils } from "@osmosis-labs/unit";
import {
  isNil,
  unixNanoSecondsToSeconds,
  unixSecondsToNanoSeconds,
} from "@osmosis-labs/utils";
import { useMutation, UseMutationOptions } from "@tanstack/react-query";
import dayjs from "dayjs";

import { displayToast, ToastType } from "~/components/alert";
import { OneClickFloatingBannerDoNotShowKey } from "~/components/one-click-trading/one-click-trading-toast";
import { SPEND_LIMIT_CONTRACT_ADDRESS } from "~/config";
import { OsmosisChainInfo } from "~/config/chain";
import { useTranslation } from "~/hooks/language";
import { useWallet } from "~/hooks/use-wallet";
import { displayHumanizedTime, humanizeTime } from "~/utils/date";
import { api, RouterInputs, RouterOutputs } from "~/utils/trpc";

export class CreateOneClickSessionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WalletSelectOneClickError";
  }
}

const textEncoder = new TextEncoder();

/** How long after its end a 1CT session is removed when creating a new one. */
const EXPIRED_SESSION_REMOVAL_GRACE_SECONDS = 60 * 60;

/** Messages a 1-Click Trading session may sign. */
const ONE_CLICK_TRADING_MESSAGES: AvailableOneClickTradingMessages[] = [
  "/osmosis.poolmanager.v1beta1.MsgSwapExactAmountIn",
  "/osmosis.poolmanager.v1beta1.MsgSplitRouteSwapExactAmountIn",
  "/osmosis.poolmanager.v1beta1.MsgSwapExactAmountOut",
  "/osmosis.poolmanager.v1beta1.MsgSplitRouteSwapExactAmountOut",
  "/osmosis.concentratedliquidity.v1beta1.MsgWithdrawPosition",
  "/osmosis.valsetpref.v1beta1.MsgSetValidatorSetPreference",
];

/**
 * Whether an authenticator has the shape this app creates for 1-Click Trading:
 * a key, the spend-limit contract with a daily reset, and message filters for
 * 1CT messages only (earlier app versions allowed a subset of today's list).
 * Other permissions built on the same contract are left alone.
 */
function isAuthenticatorOneClickTradingSession({
  authenticator,
}: {
  authenticator: ParsedAuthenticator;
}) {
  return (
    authenticator.type === "AllOf" &&
    authenticator.subAuthenticators.some(
      (sub) => sub.type === "SignatureVerification"
    ) &&
    authenticator.subAuthenticators.some(
      (sub) =>
        sub.type === "CosmwasmAuthenticatorV1" &&
        sub.contract === SPEND_LIMIT_CONTRACT_ADDRESS &&
        sub.params?.reset_period === "day"
    ) &&
    authenticator.subAuthenticators.some(
      (sub) =>
        sub.type === "AnyOf" &&
        sub.subAuthenticators.length > 0 &&
        sub.subAuthenticators.every(
          (sub) =>
            sub.type === "MessageFilter" &&
            (ONE_CLICK_TRADING_MESSAGES as string[]).includes(sub["@type"])
        )
    )
  );
}

/**
 * Session end (unix seconds) and daily spend limit (quote denom base units),
 * read from the spend-limit params of a 1-Click Trading authenticator.
 * Undefined when the authenticator isn't a 1CT session or its end can't be
 * read. `limit` is undefined when it can't be read.
 */
function getOneClickTradingSessionTerms(
  authenticator: ParsedAuthenticator
): { endUnix: number; limit?: string } | undefined {
  if (
    authenticator.type !== "AllOf" ||
    !isAuthenticatorOneClickTradingSession({ authenticator })
  ) {
    return undefined;
  }

  const spendLimit = authenticator.subAuthenticators.find(
    (sub): sub is Omit<CosmwasmAuthenticatorV1, "id"> =>
      sub.type === "CosmwasmAuthenticatorV1" &&
      sub.contract === SPEND_LIMIT_CONTRACT_ADDRESS
  );
  const end: unknown = spendLimit?.params?.time_limit?.end;
  if (typeof end !== "string" || !/^\d+$/.test(end)) return undefined;

  const limit: unknown = spendLimit?.params?.limit;

  return {
    endUnix: unixNanoSecondsToSeconds(end),
    limit: typeof limit === "string" && /^\d+$/.test(limit) ? limit : undefined,
  };
}

type OneClickTradingSessionSummary = {
  id: string;
  endUnix: number;
  /** Daily spend limit in quote denom base units, if readable. */
  limit?: string;
};

/**
 * Splits the account's 1-Click Trading authenticators that don't belong to the
 * session stored in this browser into live and expired ones. Authenticators
 * whose session end can't be read are left out, so they're never removed.
 */
export function getOrphanedOneClickTradingSessions({
  authenticators,
  currentPublicKey,
  nowUnixSeconds,
}: {
  authenticators: ParsedAuthenticator[];
  /** Public key of the session stored in this browser, if any. */
  currentPublicKey?: string;
  nowUnixSeconds: number;
}) {
  const live: OneClickTradingSessionSummary[] = [];
  const expired: OneClickTradingSessionSummary[] = [];

  for (const authenticator of authenticators) {
    if (authenticator.type !== "AllOf") continue;

    const terms = getOneClickTradingSessionTerms(authenticator);
    if (terms === undefined) continue;

    const publicKey = authenticator.subAuthenticators.find(
      (sub) => sub.type === "SignatureVerification"
    );
    if (
      currentPublicKey &&
      publicKey?.type === "SignatureVerification" &&
      publicKey.publicKey === currentPublicKey
    ) {
      continue;
    }

    (terms.endUnix > nowUnixSeconds ? live : expired).push({
      id: authenticator.id,
      ...terms,
    });
  }

  return { live, expired };
}

function getOneClickTradingSessionAuthenticator({
  key,
  allowedAmount,
  allowedMessages,
  sessionPeriod,
}: {
  key: PrivKeySecp256k1;
  allowedMessages: AvailableOneClickTradingMessages[];
  allowedAmount: string;
  sessionPeriod: OneClickTradingTimeLimit;
}): {
  authenticatorType: AuthenticatorType;
  data: Uint8Array;
} {
  const signatureVerification = {
    type: "SignatureVerification",
    config: toBase64(key.getPubKey().toBytes()),
  };

  const spendLimitParams = toBase64(
    textEncoder.encode(
      JSON.stringify({
        limit: allowedAmount,
        reset_period: "day" as OneClickTradingResetPeriods,
        time_limit: sessionPeriod,
      })
    )
  );
  const spendLimit = {
    type: "CosmwasmAuthenticatorV1",
    config: toBase64(
      textEncoder.encode(
        `{"contract": "${SPEND_LIMIT_CONTRACT_ADDRESS}", "params": "${spendLimitParams}"}`
      )
    ),
  };

  const messageFilters = allowedMessages.map((message) => ({
    type: "MessageFilter",
    config: toBase64(textEncoder.encode(`{"@type":"${message}"}`)),
  }));

  const messageFilterAnyOf = {
    type: "AnyOf",
    config: toBase64(textEncoder.encode(JSON.stringify(messageFilters))),
  };

  const compositeAuthData = [
    signatureVerification,
    spendLimit,
    messageFilterAnyOf,
  ];

  // We return the message structure we want to broadcase here,
  // not the structure of the authenticator returned from the chain.
  return {
    authenticatorType: "AllOf",
    data: textEncoder.encode(JSON.stringify(compositeAuthData)),
  };
}

export async function getAuthenticatorIdFromTx({
  events,
  userOsmoAddress,
  fallbackGetAuthenticatorId,
  publicKey,
}: {
  events: DeliverTxResponse["events"];
  userOsmoAddress: string;
  publicKey: string;
  fallbackGetAuthenticatorId: (
    input: RouterInputs["local"]["oneClickTrading"]["getSessionAuthenticator"]
  ) => Promise<
    RouterOutputs["local"]["oneClickTrading"]["getSessionAuthenticator"]
  >;
}) {
  let authenticatorId: string | undefined = events
    ?.find(
      ({ type, attributes }) =>
        type === "message" &&
        attributes.some(({ key, value }) => key === "authenticator_id" && value)
    )
    ?.attributes?.find(({ key }) => key === "authenticator_id")?.value;

  if (!authenticatorId) {
    try {
      const authenticator = await fallbackGetAuthenticatorId({
        userOsmoAddress,
        publicKey,
      });
      if (!authenticator || isNil(authenticator?.id)) {
        throw new Error("Authenticator id is not found");
      }
      authenticatorId = authenticator.id;
    } catch (error) {
      throw new CreateOneClickSessionError(
        "Failed to fetch account public key and authenticators."
      );
    }
  }

  if (!authenticatorId) {
    throw new CreateOneClickSessionError("Authenticator id is not found");
  }

  return authenticatorId;
}

export async function onAdd1CTSession({
  privateKey,
  tx,
  userOsmoAddress,
  fallbackGetAuthenticatorId,
  walletApi,
  allowedMessages,
  sessionPeriod,
  spendLimitTokenDecimals,
  transaction1CTParams,
  allowedAmount,
  t,
}: {
  privateKey: PrivKeySecp256k1;
  tx: DeliverTxResponse;
  userOsmoAddress: string;
  fallbackGetAuthenticatorId: Parameters<
    typeof getAuthenticatorIdFromTx
  >[0]["fallbackGetAuthenticatorId"];
  walletApi: Pick<
    ReturnType<typeof useWallet>,
    "setOneClickTradingInfo" | "setShouldUseOneClickTrading"
  >;
  allowedMessages: AvailableOneClickTradingMessages[];
  sessionPeriod: OneClickTradingTimeLimit;
  spendLimitTokenDecimals: number;
  transaction1CTParams: OneClickTradingTransactionParams;
  allowedAmount: string;
  t: ReturnType<typeof useTranslation>["t"];
}) {
  const publicKey = toBase64(privateKey.getPubKey().toBytes());

  const authenticatorId = await getAuthenticatorIdFromTx({
    events: tx.events,
    userOsmoAddress,
    fallbackGetAuthenticatorId,
    publicKey,
  });

  await walletApi.setOneClickTradingInfo({
    authenticatorId,
    publicKey,
    sessionKey: toBase64(privateKey.toBytes()),
    allowedMessages,
    sessionPeriod,
    sessionStartedAtUnix: dayjs().unix(),
    networkFeeLimit: transaction1CTParams.networkFeeLimit,
    spendLimit: {
      amount: allowedAmount,
      decimals: spendLimitTokenDecimals,
    },
    hasSeenExpiryToast: false,
    humanizedSessionPeriod: transaction1CTParams.sessionPeriod.end,
    userOsmoAddress,
  });

  localStorage.setItem(OneClickFloatingBannerDoNotShowKey, "true");
  await walletApi.setShouldUseOneClickTrading({ nextValue: true });

  const sessionEndDate = dayjs.unix(
    unixNanoSecondsToSeconds(sessionPeriod.end)
  );
  const humanizedTime = humanizeTime(sessionEndDate);
  displayToast(
    {
      titleTranslationKey: "oneClickTrading.toast.oneClickTradingActive",
      captionElement: (
        <p className="text-sm text-osmoverse-300 md:text-xs">
          {displayHumanizedTime({ humanizedTime, t })} {t("remaining")}
        </p>
      ),
    },
    ToastType.ONE_CLICK_TRADING
  );
}

/**
 * Runs the session update that rides along with a trade. The trade has already
 * landed, so a failure here is reported as a 1-Click Trading error rather than
 * a failed trade.
 */
export async function update1CTSessionAfterTrade(
  update: () => Promise<void>,
  type: "create-1ct-session" | "remove-1ct-session"
) {
  try {
    await update();
  } catch (e) {
    console.error("Failed to update the 1-Click Trading session", e);
    displayToast(
      {
        titleTranslationKey:
          type === "create-1ct-session"
            ? "oneClickTrading.toast.currentlyUnavailable"
            : "oneClickTrading.toast.errorEndingSession",
        captionTranslationKey: "oneClickTrading.toast.pleaseTryAgain",
      },
      ToastType.ERROR
    );
  }
}

export async function makeCreate1CTSessionMessage({
  transaction1CTParams,
  spendLimitTokenDecimals,
  additionalAuthenticatorsToRemove,
  userOsmoAddress,
  apiUtils,
}: {
  transaction1CTParams: OneClickTradingTransactionParams;
  spendLimitTokenDecimals: number;
  additionalAuthenticatorsToRemove?: bigint[];
  userOsmoAddress: string;
  apiUtils: ReturnType<typeof api.useUtils>;
}) {
  let authenticators: ParsedAuthenticator[];
  try {
    ({ authenticators } =
      await apiUtils.local.oneClickTrading.getAuthenticators.fetch({
        userOsmoAddress,
      }));
  } catch (error) {
    throw new CreateOneClickSessionError(
      "Failed to fetch account public key and authenticators."
    );
  }
  // This tx changes the list, so don't let the profile reuse it from cache.
  await apiUtils.local.oneClickTrading.getAuthenticators.invalidate(
    { userOsmoAddress },
    { refetchType: "none" }
  );

  const key = PrivKeySecp256k1.generateRandomKey();
  const allowedAmount = transaction1CTParams.spendLimit
    .toDec()
    .mul(DecUtils.getTenExponentN(spendLimitTokenDecimals))
    .truncate()
    .toString();
  const allowedMessages = ONE_CLICK_TRADING_MESSAGES;

  let sessionPeriod: OneClickTradingTimeLimit;
  switch (transaction1CTParams.sessionPeriod.end) {
    case "1hour":
      sessionPeriod = {
        end: unixSecondsToNanoSeconds(dayjs().add(1, "hour").unix()),
      };
      break;
    case "1day":
      sessionPeriod = {
        end: unixSecondsToNanoSeconds(dayjs().add(1, "day").unix()),
      };
      break;
    case "7days":
      sessionPeriod = {
        end: unixSecondsToNanoSeconds(dayjs().add(7, "day").unix()),
      };
      break;
    case "30days":
      sessionPeriod = {
        end: unixSecondsToNanoSeconds(dayjs().add(30, "day").unix()),
      };
      break;

    default:
      throw new Error(
        `Unsupported time limit: ${transaction1CTParams.sessionPeriod.end}`
      );
  }

  const oneClickTradingAuthenticator = getOneClickTradingSessionAuthenticator({
    key,
    allowedAmount,
    allowedMessages,
    sessionPeriod,
  });

  /**
   * Expired 1CT sessions (from this or any other browser) can't sign anything,
   * so remove them in the same tx to free their authenticator slots. Live
   * sessions from other browsers are left alone; the profile settings offer to
   * end those explicitly. Expiry is read from this browser's clock, so a
   * session only counts as expired once it ended more than
   * `EXPIRED_SESSION_REMOVAL_GRACE_SECONDS` ago: a clock running ahead of the
   * chain must not remove a session another browser can still use.
   */
  const { expired: expiredSessions } = getOrphanedOneClickTradingSessions({
    authenticators,
    nowUnixSeconds: dayjs().unix() - EXPIRED_SESSION_REMOVAL_GRACE_SECONDS,
  });
  const authenticatorIdsToRemove = new Set<string>([
    ...expiredSessions.map(({ id }) => id),
    ...(additionalAuthenticatorsToRemove ?? []).map((id) => id.toString()),
  ]);

  // The account holds at most 15 authenticators. If it would still be full,
  // remove the oldest remaining 1CT session to make room for the new one, as
  // before: this exception can end a live session, or one whose end can't be
  // read, without asking.
  if (authenticators.length - authenticatorIdsToRemove.size >= 15) {
    const oldestSessionId = authenticators
      .filter(
        (authenticator) =>
          isAuthenticatorOneClickTradingSession({ authenticator }) &&
          !authenticatorIdsToRemove.has(authenticator.id)
      )
      .reduce(
        (min, authenticator) => {
          if (isNil(min)) return authenticator.id;
          return new Dec(authenticator.id).lt(new Dec(min))
            ? authenticator.id
            : min;
        },
        null as string | null
      );
    if (oldestSessionId) authenticatorIdsToRemove.add(oldestSessionId);
  }

  const authenticatorsToRemove = Array.from(authenticatorIdsToRemove, (id) =>
    BigInt(id)
  );

  const addAuthenticatorMsg = makeAddAuthenticatorMsg({
    authenticatorType: oneClickTradingAuthenticator.authenticatorType,
    data: oneClickTradingAuthenticator.data,
    sender: userOsmoAddress,
  });

  const removeAuthenticatorMsgs = authenticatorsToRemove.map((id) =>
    makeRemoveAuthenticatorMsg({
      id,
      sender: userOsmoAddress,
    })
  );

  return {
    msgs: await Promise.all([...removeAuthenticatorMsgs, addAuthenticatorMsg]),
    allowedMessages,
    allowedAmount,
    sessionPeriod,
    key,
    transaction1CTParams,
    spendLimitTokenDecimals,
  };
}

export const useCreateOneClickTradingSession = ({
  onBroadcasted,
  queryOptions,
}: {
  onBroadcasted?: () => void;
  queryOptions?: Omit<
    UseMutationOptions<
      unknown,
      unknown,
      {
        spendLimitTokenDecimals: number | undefined;
        transaction1CTParams: OneClickTradingTransactionParams | undefined;
        additionalAuthenticatorsToRemove?: bigint[];
      },
      unknown
    >,
    "mutationFn"
  >;
} = {}) => {
  const walletApi = useWallet();
  const { signAndBroadcast, getChainWallet } = walletApi;

  const apiUtils = api.useUtils();
  const { t } = useTranslation();

  return useMutation({
    ...queryOptions,
    mutationFn: async ({
      transaction1CTParams,
      spendLimitTokenDecimals,
      additionalAuthenticatorsToRemove,
    }: {
      transaction1CTParams: OneClickTradingTransactionParams | undefined;
      spendLimitTokenDecimals: number | undefined;
      additionalAuthenticatorsToRemove?: bigint[];
    }) => {
      const userOsmoAddress = getChainWallet(OsmosisChainInfo.chainId).address;

      if (!userOsmoAddress) {
        throw new CreateOneClickSessionError("Osmosis account not found");
      }

      if (!transaction1CTParams) {
        throw new CreateOneClickSessionError(
          "Transaction 1CT params are not defined."
        );
      }

      if (!spendLimitTokenDecimals) {
        throw new CreateOneClickSessionError(
          "Spend limit token decimals are not defined."
        );
      }

      const { msgs, allowedMessages, allowedAmount, sessionPeriod, key } =
        await makeCreate1CTSessionMessage({
          transaction1CTParams,
          spendLimitTokenDecimals,
          additionalAuthenticatorsToRemove,
          userOsmoAddress,
          apiUtils,
        });

      const tx = await new Promise<DeliverTxResponse>((resolve, reject) => {
        signAndBroadcast(
          "addOrRemoveAuthenticators",
          msgs,
          "",
          undefined,
          undefined,
          {
            onBroadcasted,
            onFulfill: (tx) => {
              if (tx.code === 0) {
                resolve(tx);
              } else {
                reject(new Error("Transaction failed"));
              }
            },
          }
        ).catch((error) => {
          reject(error);
        });
      });

      await onAdd1CTSession({
        privateKey: key,
        tx,
        userOsmoAddress,
        fallbackGetAuthenticatorId:
          apiUtils.local.oneClickTrading.getSessionAuthenticator.fetch,
        walletApi,
        allowedMessages,
        sessionPeriod,
        spendLimitTokenDecimals,
        transaction1CTParams,
        allowedAmount,
        t,
      });
    },
  });
};
