import { ChainWalletBase, MainWalletBase, Wallet } from "@cosmos-kit/core";

import { HualletClient } from "~/integrations/huallet/client";

/** Resolves to `undefined` if Huallet is not installed. */
async function getHuallet() {
  if (window.huallet || document.readyState === "complete") {
    return window.huallet;
  }

  // The in-app browser may inject the provider after the page starts running.
  await new Promise((resolve) => {
    window.addEventListener("huallet#initialized", resolve, { once: true });
    window.addEventListener("load", resolve, { once: true });
  });
  return window.huallet;
}

export class HualletExtensionWallet extends MainWalletBase {
  constructor(walletInfo: Wallet) {
    super(walletInfo, ChainWalletBase);
  }

  async initClient() {
    this.initingClient();
    const huallet = await getHuallet();
    this.initClientDone(huallet ? new HualletClient(huallet) : undefined);
  }
}
