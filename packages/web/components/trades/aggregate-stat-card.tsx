import classNames from "classnames";
import { FunctionComponent, ReactNode } from "react";

import { Stat } from "~/components/pages/asset-info-page/details";

/** One aggregation window's stat rows inside a bordered card. */
export const AggregateStatCard: FunctionComponent<{
  title: string;
  /** Shown beside the title, e.g. when the window is only partly covered. */
  subtitle?: ReactNode;
  stats: { key: string; title: string; value: ReactNode }[];
  isLoading?: boolean;
  className?: string;
}> = ({ title, subtitle, stats, isLoading, className }) => (
  <div
    className={classNames(
      "flex flex-col gap-4 rounded-3xl border border-osmoverse-700 p-6",
      className
    )}
  >
    <div className="flex items-baseline justify-between gap-2">
      <h6 className="text-osmoverse-200">{title}</h6>
      {subtitle && (
        <span className="caption text-osmoverse-300">{subtitle}</span>
      )}
    </div>
    <ul className="flex flex-col gap-3">
      {stats.map(({ key, title, value }) => (
        <Stat key={key} title={title} value={value} isLoading={isLoading} />
      ))}
    </ul>
  </div>
);
