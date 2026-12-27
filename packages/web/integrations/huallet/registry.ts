import type { Wallet } from "@cosmos-kit/core";

export const hualletExtensionInfo: Wallet = {
  name: "huallet-extension",
  prettyName: "Huallet",
  mode: "extension",
  // The Huallet Android app injects the same provider in its in-app browser.
  mobileDisabled: false,
  rejectMessage: {
    source: "Request rejected",
  },
  connectEventNamesOnWindow: ["huallet_keystorechange"],
  downloads: [
    {
      device: "desktop",
      browser: "chrome",
      link: "https://chromewebstore.google.com/detail/huallet/fjknmpfabobcbpmcklpoefjpdpmpnhmo",
    },
    {
      device: "desktop",
      browser: "firefox",
      link: "https://addons.mozilla.org/firefox/addon/huallet/",
    },
    {
      link: "https://github.com/ChihuahuaChain/huallet#readme",
    },
  ],
};
