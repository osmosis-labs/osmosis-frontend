import { BondStatus } from "@osmosis-labs/types";

import { queryValidators } from "../../../cosmos";
import { queryValidatorThumbnail } from "../../../keybase";
import { getValidatorsWithInfos } from "../validator";

jest.mock("../../../cosmos", () => ({ queryValidators: jest.fn() }));
jest.mock("../../../keybase", () => ({ queryValidatorThumbnail: jest.fn() }));

it("retains thumbnails across list refreshes and retries failed lookups", async () => {
  jest.useFakeTimers();
  try {
    const validators = ["first", "second"].map((identity) => ({
      operator_address: identity,
      description: { identity, moniker: identity },
      commission: { commission_rates: { rate: "0.1" } },
    }));
    (queryValidators as jest.Mock).mockResolvedValue({ validators });
    const thumbnail = jest.mocked(queryValidatorThumbnail);
    thumbnail
      .mockResolvedValueOnce("first.png")
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce("second.png");
    const load = () =>
      getValidatorsWithInfos({ chainList: [], status: BondStatus.Bonded });
    expect((await load()).map((v) => v.validatorImgSrc)).toEqual([
      "first.png",
      "",
    ]);
    jest.advanceTimersByTime(31_000);
    expect((await load()).map((v) => v.validatorImgSrc)).toEqual([
      "first.png",
      "second.png",
    ]);
    expect(thumbnail).toHaveBeenCalledTimes(3);
    expect(thumbnail).toHaveBeenLastCalledWith({ identity: "second" });
  } finally {
    jest.useRealTimers();
  }
});
