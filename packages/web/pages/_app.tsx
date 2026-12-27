// Must stay first: configures zod before any imported module builds a schema.
import "~/config/zod";
import "react-toastify/dist/ReactToastify.css"; // some styles overridden in globals.css
import "../styles/globals.css";

import dayjs from "dayjs";
import advancedFormat from "dayjs/plugin/advancedFormat";
import duration from "dayjs/plugin/duration";
import isBetween from "dayjs/plugin/isBetween";
import localizedFormat from "dayjs/plugin/localizedFormat";
import relativeTime from "dayjs/plugin/relativeTime";
import updateLocale from "dayjs/plugin/updateLocale";
import utc from "dayjs/plugin/utc";
import type { AppProps } from "next/app";
import Head from "next/head";
import { NuqsAdapter } from "nuqs/adapters/next/pages";
import { FunctionComponent, ReactNode, useEffect, useMemo } from "react";
import { ErrorBoundary } from "react-error-boundary";
import { Bounce, ToastContainer } from "react-toastify";
import { WagmiProvider } from "wagmi";

import { Icon } from "~/components/assets";
import { ErrorFallback } from "~/components/error/error-fallback";
import { MainLayout } from "~/components/layouts";
import { MainLayoutMenu } from "~/components/main-menu";
import { inter, poppins } from "~/config/fonts";
import {
  ensureEvmConnectorsLoaded,
  hasPersistedEvmSdkSession,
  wagmiConfig,
} from "~/config/wagmi";
import { MultiLanguageProvider, useTranslation } from "~/hooks";
import { ImmersiveBridge } from "~/hooks/bridge";
import { useFeatureFlags } from "~/hooks/use-feature-flags";
import { useWallet } from "~/hooks/use-wallet";
import { WalletSelectProvider } from "~/hooks/use-wallet-select";
import { SEO } from "~/next-seo.config";
import { api } from "~/utils/trpc";

// Note: for some reason, the above two icons were displaying black backgrounds when using sprite SVG.
import dayjsLocaleEs from "../localizations/dayjs-locale-es.js";
import dayjsLocaleKo from "../localizations/dayjs-locale-ko.js";
import en from "../localizations/en.json";
import { StoreProvider } from "../stores";

dayjs.extend(relativeTime);
dayjs.extend(advancedFormat);
dayjs.extend(duration);
dayjs.extend(utc);
dayjs.extend(updateLocale);
dayjs.extend(isBetween);
dayjs.extend(localizedFormat);
dayjs.updateLocale("es", dayjsLocaleEs);
dayjs.updateLocale("ko", dayjsLocaleKo);

const DEFAULT_LANGUAGE = "en";

const FONT_VARIABLES_CSS = `:root { --font-inter: ${inter.style.fontFamily}; --font-poppins: ${poppins.style.fontFamily}; }`;

function MyApp({ Component, pageProps }: AppProps) {
  useEffect(() => {
    if (hasPersistedEvmSdkSession()) {
      void ensureEvmConnectorsLoaded();
    }
  }, []);

  return (
    <NuqsAdapter>
      <Head>
        <style>{FONT_VARIABLES_CSS}</style>
      </Head>
      <WagmiProvider config={wagmiConfig}>
        <MultiLanguageProvider
          defaultLanguage={DEFAULT_LANGUAGE}
          defaultTranslations={{ en }}
        >
          <StoreProvider>
            <WalletSelectProvider>
              <ErrorBoundary fallback={<ErrorFallback />}>
                <SEO />
                <ToastContainer
                  toastStyle={{
                    backgroundColor: "#2d2755",
                  }}
                  transition={Bounce}
                  newestOnTop
                />
                <MainLayoutWrapper>
                  {Component && <Component {...pageProps} />}
                </MainLayoutWrapper>
                <ImmersiveBridge />
              </ErrorBoundary>
            </WalletSelectProvider>
          </StoreProvider>
        </MultiLanguageProvider>
      </WagmiProvider>
    </NuqsAdapter>
  );
}

const MainLayoutWrapper: FunctionComponent<{
  children: ReactNode;
}> = ({ children }) => {
  const { t } = useTranslation();
  const flags = useFeatureFlags();

  const { wallet: osmosisWallet } = useWallet();

  // Render immediately once flags are initialized or already available from
  // the localStorage cache on returning visits, avoiding a blank sidebar flash.
  const hasMenuFlags = flags._isInitialized || flags.staking !== undefined;

  const menus = useMemo(() => {
    if (!hasMenuFlags) {
      return [];
    }

    const menuItems: (MainLayoutMenu | null)[] = [
      {
        label: t("limitOrders.trade"),
        link: "/",
        icon: <Icon id="trade" className="h-6 w-6" />,
        selectionTest: /\/$/,
      },
      {
        label: t("menu.portfolio"),
        link: "/portfolio",
        icon: <Icon id="portfolio" className="h-6 w-6" />,
        selectionTest: /\/portfolio/,
      },
      {
        label: t("menu.assets"),
        link: "/assets",
        icon: <Icon id="assets" className="h-6 w-6" />,
        selectionTest: /\/assets/,
      },
      flags.staking
        ? {
            label: t("menu.stake"),
            link: "/stake",
            icon: <Icon id="ticket" className="h-6 w-6" />,
            selectionTest: /\/stake/,
          }
        : {
            label: t("menu.stake"),
            link:
              osmosisWallet?.walletInfo?.stakeUrl ??
              "https://wallet.keplr.app/chains/osmosis",
            icon: <Icon id="ticket" className="h-6 w-6" />,
          },
      {
        label: t("menu.pools"),
        link: "/pools",
        icon: <Icon id="pool" className="h-6 w-6" />,
        selectionTest: /\/pools/,
      },
      flags.lend
        ? {
            label: t("menu.lend"),
            link: "/lend",
            icon: <Icon id="coins" className="h-6 w-6" />,
            selectionTest: /\/lend/,
          }
        : null,
    ];

    return menuItems.filter(Boolean) as MainLayoutMenu[];
  }, [
    flags.lend,
    flags.staking,
    hasMenuFlags,
    osmosisWallet?.walletInfo?.stakeUrl,
    t,
  ]);

  const secondaryMenuItems = useMemo<MainLayoutMenu[]>(() => {
    // Wait for the flag-gated primary menu so these links don't render first
    // and then jump down when it appears.
    if (!hasMenuFlags) {
      return [];
    }

    return [
      {
        label: t("menu.vote"),
        link:
          osmosisWallet?.walletInfo?.governanceUrl ??
          "https://wallet.keplr.app/chains/osmosis?tab=governance",
        icon: <Icon id="vote" className="h-6 w-6" />,
        // The wallet governance link doesn't work on mobile.
        hideOnMobile: true,
      },
      {
        label: t("menu.info"),
        link: "https://www.datalenses.zone/chain/osmosis/overview",
        icon: <Icon id="chart" className="h-6 w-6" />,
      },
      {
        label: t("menu.featureRequests"),
        link: "https://forum.osmosis.zone/c/site-feedback/2",
        icon: <Icon id="gift" className="h-6 w-6" />,
      },
      {
        label: t("menu.help"),
        link: "https://support.osmosis.zone/",
        icon: <Icon id="help-circle" className="h-6 w-6" />,
      },
    ];
  }, [hasMenuFlags, t, osmosisWallet?.walletInfo?.governanceUrl]);

  return (
    <MainLayout menus={menus} secondaryMenuItems={secondaryMenuItems}>
      {children}
    </MainLayout>
  );
};

export default api.withTRPC(MyApp);
