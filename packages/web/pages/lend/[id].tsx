import type { NextPage } from "next";
import Link from "next/link";
import { useRouter } from "next/router";
import { NextSeo } from "next-seo";
import { useState } from "react";

import { Icon } from "~/components/assets";
import { ActionCard } from "~/components/lend/action-card";
import { BackstopCard } from "~/components/lend/backstop-card";
import { InterestSplit, RateCurve } from "~/components/lend/market-details";
import { PrototypeBar } from "~/components/lend/prototype-bar";
import { useLendPoolText } from "~/components/lend/shared";
import { LendMarketsTable } from "~/components/lend/tables";
import { Skeleton } from "~/components/ui/skeleton";
import { useTranslation } from "~/hooks";
import { useLend } from "~/hooks/lend/use-lend";
import type { LendPool } from "~/utils/lend/engine";
import { LEND_POOLS } from "~/utils/lend/markets";

const BackLink = () => {
  const { t } = useTranslation();
  return (
    <Link
      href="/lend"
      className="body2 flex w-fit items-center gap-1 rounded-lg text-osmoverse-200 transition-colors duration-150 hover:text-white-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-wosmongton-300"
    >
      <Icon id="chevron-left" width={16} height={16} />
      {t("lend.allPools")}
    </Link>
  );
};

const PoolContent = ({ pool }: { pool: LendPool }) => {
  const poolText = useLendPoolText();
  const lend = useLend();
  const [symbol, setSymbol] = useState(pool.assets[0].symbol);
  const { name, description } = poolText(pool.id);

  return (
    <>
      <NextSeo title={name} description={description} />
      <PrototypeBar hasLivePrices={lend?.hasLivePrices ?? true} />
      <header className="flex flex-col gap-2">
        <BackLink />
        <h1 className="text-h5 font-h5">{name}</h1>
        <p className="body1 max-w-[65ch] text-osmoverse-200">{description}</p>
      </header>
      {lend ? (
        <div className="grid grid-cols-[minmax(0,1fr)_23rem] items-start gap-6 lg:grid-cols-1">
          <LendMarketsTable
            pool={pool}
            lend={lend}
            symbol={symbol}
            onSelectSymbol={setSymbol}
          />
          <aside className="sticky top-[5.5rem] row-span-2 lg:static lg:row-span-1">
            <ActionCard
              pool={pool}
              lend={lend}
              symbol={symbol}
              onSelectSymbol={setSymbol}
            />
          </aside>
          <div className="flex min-w-0 flex-col gap-6">
            <RateCurve pool={pool} lend={lend} symbol={symbol} />
            <BackstopCard pool={pool} lend={lend} />
            <InterestSplit pool={pool} lend={lend} />
          </div>
        </div>
      ) : (
        <Skeleton className="h-[32rem] w-full" />
      )}
    </>
  );
};

const LendPoolPage: NextPage = () => {
  const { t } = useTranslation();
  const router = useRouter();
  const pool = LEND_POOLS.find(({ id }) => id === router.query.id);

  return (
    <main className="m-auto flex max-w-container flex-col gap-8 px-8 py-8 md:gap-6 md:px-3 md:py-4">
      {pool ? (
        <PoolContent key={pool.id} pool={pool} />
      ) : router.isReady ? (
        <div className="flex flex-col gap-3">
          <BackLink />
          <h1 className="text-h5 font-h5">{t("lend.notFound")}</h1>
        </div>
      ) : (
        <Skeleton className="h-[32rem] w-full" />
      )}
    </main>
  );
};

export default LendPoolPage;
