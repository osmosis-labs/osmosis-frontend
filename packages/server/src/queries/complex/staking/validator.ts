import { BondStatus, Chain } from "@osmosis-labs/types";
import { Dec, RatePretty } from "@osmosis-labs/unit";
import { LRUCache } from "lru-cache";

import { queryValidators } from "../../../queries/cosmos";
import { queryValidatorThumbnail } from "../../../queries/keybase";
import { LARGE_LRU_OPTIONS } from "../../../utils/cache";
import { cached, type CacheEntry } from "../../../utils/cached";

const validatorsCache = new LRUCache<string, CacheEntry>(LARGE_LRU_OPTIONS);

const thumbnails = new LRUCache<string, CacheEntry>(LARGE_LRU_OPTIONS);
type Validators = Awaited<ReturnType<typeof getValidators>>;
const indexes = new WeakMap<Validators, Map<string, Validators[number]>>();
function lookup(validators: Validators, address: string) {
  let index = indexes.get(validators);
  if (!index) {
    index = new Map(validators.map((v) => [v.operator_address, v]));
    indexes.set(validators, index);
  }
  return index.get(address);
}

export async function getValidators({
  chainList,
  status,
}: {
  chainList: Chain[];
  status: BondStatus;
}) {
  return cached({
    cache: validatorsCache,
    key: `validators-${status}`,
    ttl: 1000 * 60 * 5, // 5 minutes
    getFreshValue: async () => {
      return (await queryValidators({ chainList, status })).validators;
    },
  });
}

export async function getValidatorInfo({
  chainList,
  validatorBech32Address,
}: {
  chainList: Chain[];
  validatorBech32Address: string;
}) {
  return cached({
    cache: validatorsCache,
    key: `validator-${validatorBech32Address}`,
    ttl: 1000 * 30, // 30 seconds
    getFreshValue: async () => {
      const bonded = await getValidators({
        chainList,
        status: BondStatus.Bonded,
      });
      let validator = lookup(bonded, validatorBech32Address);
      const inactive = !validator;
      if (!validator) {
        const unbonded = await getValidators({
          chainList,
          status: BondStatus.Unbonded,
        });
        validator = lookup(unbonded, validatorBech32Address);
      }
      const jailed = inactive && validator?.jailed;
      const identity = validator?.description.identity;
      const thumbnail = identity
        ? await cached({
            cache: thumbnails,
            key: identity,
            ttl: 24 * 60 * 60 * 1000,
            getFreshValue: () => queryValidatorThumbnail({ identity }),
          }).catch(() => "")
        : validator
          ? ""
          : undefined;

      const commissionRateRaw = validator?.commission.commission_rates.rate;

      return {
        validatorName: validator?.description.moniker,
        validatorCommission: commissionRateRaw
          ? new RatePretty(new Dec(commissionRateRaw))
          : undefined,
        validatorImgSrc: thumbnail,
        inactive: jailed ? "jailed" : inactive ? "inactive" : undefined,
      };
    },
  });
}

export async function getValidatorsWithInfos({
  chainList,
  status,
}: {
  chainList: Chain[];
  status: BondStatus;
}) {
  return cached({
    cache: validatorsCache,
    key: `validator-infos-${status}`,
    ttl: 1000 * 30, // 30 seconds
    getFreshValue: async () => {
      const validators = await getValidators({ chainList, status });

      return Promise.all(
        validators.map((validator) =>
          getValidatorInfo({
            chainList,
            validatorBech32Address: validator.operator_address,
          }).then((info) => ({ ...validator, ...info }))
        )
      );
    },
  });
}
