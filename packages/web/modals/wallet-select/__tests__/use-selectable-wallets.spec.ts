import { renderHook } from "@testing-library/react";

import { useSelectableWallets } from "../use-selectable-wallets";

jest.mock("~/config/wagmi", () => ({ useEnsureEvmConnectors: jest.fn() }));
jest.mock("~/hooks/evm-wallet", () => ({
  useConnectEvmWallet: () => ({ connectors: [] }),
}));

const cosmosWalletNames = (isMobile: boolean) =>
  renderHook(() =>
    useSelectableWallets({ isMobile, includedWallets: ["cosmos"] })
  ).result.current.cosmosWallets.map(({ name }) => name);

afterEach(() => {
  delete window.huallet;
});

describe("useSelectableWallets with Huallet", () => {
  it("lists Huallet on desktop", () => {
    expect(cosmosWalletNames(false)).toContain("huallet-extension");
  });

  it("hides Huallet on mobile when it is not injected", () => {
    expect(cosmosWalletNames(true)).toEqual(["keplr-mobile"]);
  });

  it("adds Huallet to the wallet connect options on mobile", () => {
    window.huallet = {} as Window["huallet"];
    expect(cosmosWalletNames(true)).toEqual([
      "keplr-mobile",
      "huallet-extension",
    ]);
  });
});
