import { Dec } from "@osmosis-labs/unit";
import { isBusinessDay, Time } from "lightweight-charts";

import { FormatOptions, formatPretty } from "~/utils/formatter";
import { dateTimeFormatter } from "~/utils/intl";
import { getDecimalCount } from "~/utils/number";

export const priceFormatter = (price: number) => {
  const minimumDecimals = 2;
  const maxDecimals = Math.max(getDecimalCount(price), minimumDecimals);

  /**
   * Exclude negative and small values
   */
  if (price < 0 || price < 10e-17) {
    return "";
  }

  const priceDec = new Dec(price);

  const formatOpts: FormatOptions = {
    notation: "compact",
  };

  return formatPretty(priceDec, {
    maxDecimals,
    currency: "USD",
    style: "currency",
    ...formatOpts,
  });
};

export const timepointToDate = (timePoint: Time) => {
  if (typeof timePoint === "string") return new Date(timePoint);
  if (!isBusinessDay(timePoint)) return new Date(timePoint * 1000);
  return new Date(Date.UTC(timePoint.year, timePoint.month - 1, timePoint.day));
};

export const timepointToString = (
  timePoint: Time,
  formatOptions: Intl.DateTimeFormatOptions,
  locale?: string
) => {
  const date = timepointToDate(timePoint);

  if (Number.isNaN(date.getTime())) return "Invalid Date";
  // With no fields, toLocaleString includes both date and time by default.
  if (Object.keys(formatOptions).length === 0)
    return date.toLocaleString(locale);
  return dateTimeFormatter(locale, formatOptions).format(date);
};
