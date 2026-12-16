import {
  getTrades,
  getTradesAggregates,
  SQS_TRADE_WINDOWS,
} from "@osmosis-labs/server";
import { z } from "zod";

import { createTRPCRouter, publicProcedure } from "./api";

const TradesScopeSchema = z.object({
  poolId: z
    .string()
    .regex(/^[1-9]\d*$/)
    .optional(),
  coinMinimalDenom: z.string().min(1).optional(),
  /** Swap message sender. Contract addresses are accepted, since contract
   *  routed swaps carry the contract as sender. */
  wallet: z.string().startsWith("osmo1").optional(),
});

const requireScope = (v: z.infer<typeof TradesScopeSchema>) =>
  Boolean(v.poolId || v.coinMinimalDenom);
const requireScopeMessage = {
  message: "must specify poolId or coinMinimalDenom",
};

export const tradesRouter = createTRPCRouter({
  getTrades: publicProcedure
    .input(
      TradesScopeSchema.extend({
        limit: z.number().int().min(1).max(100).default(50),
        /** Opaque SQS cursor (`nextCursor` of the previous page). */
        cursor: z.string().nullish(),
      }).refine(requireScope, requireScopeMessage)
    )
    .query(({ input: { cursor, ...input }, ctx }) =>
      getTrades({
        ...input,
        cursor: cursor ?? undefined,
        assetLists: ctx.assetLists,
      })
    ),
  getTradesAggregates: publicProcedure
    .input(
      TradesScopeSchema.extend({
        windows: z
          .array(z.enum(SQS_TRADE_WINDOWS))
          .min(1)
          .default([...SQS_TRADE_WINDOWS]),
      }).refine(requireScope, requireScopeMessage)
    )
    .query(({ input }) => getTradesAggregates(input)),
});
