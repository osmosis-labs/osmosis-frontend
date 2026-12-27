import type { NextPage } from "next";
import { NextSeo } from "next-seo";

import { PrototypeBar } from "~/components/lend/prototype-bar";
import { LendPoolsTable, LendPositionsTable } from "~/components/lend/tables";
import { Skeleton } from "~/components/ui/skeleton";
import { useTranslation } from "~/hooks";
import { useLend } from "~/hooks/lend/use-lend";

const LendPage: NextPage = () => {
  const { t } = useTranslation();
  const lend = useLend();

  return (
    <main className="m-auto flex max-w-container flex-col gap-10 px-8 py-8 md:gap-8 md:px-3 md:py-4">
      <NextSeo
        title={t("seo.lend.title")}
        description={t("seo.lend.description")}
      />
      <PrototypeBar hasLivePrices={lend?.hasLivePrices ?? true} />
      {lend ? (
        <>
          <LendPositionsTable lend={lend} />
          <section className="flex flex-col gap-3">
            <h1 className="text-h5 font-h5">{t("lend.heading")}</h1>
            <p className="body1 max-w-[65ch] pb-3 text-osmoverse-200">
              {t("lend.intro")}
            </p>
            <LendPoolsTable lend={lend} />
          </section>
        </>
      ) : (
        <Skeleton className="h-80 w-full" />
      )}
    </main>
  );
};

export default LendPage;
