import type { ChainRecord } from "@cosmos-kit/core";

import { CosmosWalletRegistry } from "~/config/wallet-registry";
import { HualletExtensionWallet } from "~/integrations/huallet";
import { hualletExtensionInfo } from "~/integrations/huallet/registry";

const inj = {
  coinDenom: "INJ",
  coinMinimalDenom: "inj",
  coinDecimals: 18,
  // Relative, as in the client chain list.
  coinImageUrl: "/tokens/generated/inj.svg",
};

const injective = {
  chain_id: "injective-1",
  prettyName: "Injective",
  slip44: 60,
  bech32Config: { bech32PrefixAccAddr: "inj" },
  apis: {
    rpc: [{ address: "https://rpc.injective" }],
    rest: [{ address: "https://rest.injective" }],
  },
  currencies: [inj],
  feeCurrencies: [inj],
  stakeCurrency: inj,
  features: ["ibc-go", "eth-address-gen", "eth-key-sign"],
};

const provider = { experimentalSuggestChain: jest.fn(async () => {}) };

const setReadyState = (value: DocumentReadyState) =>
  Object.defineProperty(document, "readyState", { value, configurable: true });

const inject = () => {
  window.huallet = provider as unknown as Window["huallet"];
};

afterEach(() => {
  delete window.huallet;
  setReadyState("complete");
  jest.clearAllMocks();
});

describe("HualletExtensionWallet", () => {
  it("uses the injected provider", async () => {
    inject();
    const wallet = new HualletExtensionWallet(hualletExtensionInfo);
    await wallet.initClient();
    expect(wallet.client).toBeDefined();
  });

  it("waits for a provider injected while the page loads", async () => {
    setReadyState("loading");
    const wallet = new HualletExtensionWallet(hualletExtensionInfo);
    const init = wallet.initClient();
    inject();
    window.dispatchEvent(new Event("huallet#initialized"));
    await init;
    expect(wallet.client).toBeDefined();
  });

  it("has no client when Huallet is not installed", async () => {
    const wallet = new HualletExtensionWallet(hualletExtensionInfo);
    await wallet.initClient();
    expect(wallet.client).toBeUndefined();
  });

  it("suggests a chain with its key type flags and no relative images", async () => {
    inject();
    const wallet = new HualletExtensionWallet(hualletExtensionInfo);
    await wallet.initClient();
    await wallet.client!.addChain!({
      name: "injective",
      chain: injective,
    } as unknown as ChainRecord);

    expect(provider.experimentalSuggestChain).toHaveBeenCalledWith(
      expect.objectContaining({
        chainId: "injective-1",
        rpc: "https://rpc.injective",
        rest: "https://rest.injective",
        bip44: { coinType: 60 },
        currencies: [{ ...inj, coinImageUrl: undefined }],
        feeCurrencies: [{ ...inj, coinImageUrl: undefined }],
        stakeCurrency: { ...inj, coinImageUrl: undefined },
        features: ["ibc-go", "eth-address-gen", "eth-key-sign"],
      })
    );
  });
});

it("asks the app to set the fee, since Huallet signs it as given", () => {
  const entry = CosmosWalletRegistry.find(
    ({ name }) => name === hualletExtensionInfo.name
  );
  expect(entry?.signOptions?.preferNoSetFee).toBe(true);
});
