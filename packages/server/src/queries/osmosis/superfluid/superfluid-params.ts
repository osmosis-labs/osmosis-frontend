import { createNodeQuery } from "../../create-node-query";
import { isSuperfluidRouteGone } from "./types";

export type SuperfluidParams = {
  params: {
    minimum_risk_factor: string;
  };
};

export const querySuperfluidParams = createNodeQuery<SuperfluidParams>({
  path: "/osmosis/superfluid/v1beta1/params",
  failFast: isSuperfluidRouteGone,
});
