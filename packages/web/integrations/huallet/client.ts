import type { ChainRecord } from "@cosmos-kit/core";
import { KeplrClient } from "@cosmos-kit/keplr-extension";
import type { Chain } from "@osmosis-labs/types";

type SuggestedChain = Parameters<
  KeplrClient["client"]["experimentalSuggestChain"]
>[0];

/** Our image URLs are relative to the app and Huallet only accepts https ones. */
const withoutImage = <T extends object>(currency: T) => ({
  ...currency,
  coinImageUrl: undefined,
});

/** Huallet injects a provider with a Keplr-compatible API. */
export class HualletClient extends KeplrClient {
  /**
   * `KeplrClient` rebuilds the chain's `features` from its SDK version, which
   * loses `eth-address-gen` and `eth-key-sign`. Huallet picks the key type from
   * them, so it would show a wrong address for chains like Injective. Suggest
   * the chain from our chain list instead.
   */
  async addChain({ name, chain: registryChain }: ChainRecord) {
    // The wallet manager is created with our chain list, see `wallet-runtime.ts`.
    const chain = registryChain as Chain | undefined;
    if (!chain) throw new Error(`Chain ${name} is not provided.`);

    await this.client.experimentalSuggestChain({
      chainId: chain.chain_id,
      chainName: chain.prettyName,
      rpc: chain.apis.rpc[0]?.address ?? "",
      rest: chain.apis.rest[0]?.address ?? "",
      bip44: { coinType: chain.slip44 },
      bech32Config: chain.bech32Config,
      currencies: chain.currencies.map(
        withoutImage
      ) as SuggestedChain["currencies"],
      feeCurrencies: chain.feeCurrencies.map(
        withoutImage
      ) as SuggestedChain["feeCurrencies"],
      stakeCurrency: chain.stakeCurrency && withoutImage(chain.stakeCurrency),
      features: chain.features,
    });
  }
}
