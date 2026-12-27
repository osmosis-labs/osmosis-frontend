/** Keep a small FIFO cache per formatter type across chart ticks and table rows. */
function cachedFormatter<Options, Formatter>(
  Constructor: new (locale?: string, options?: Options) => Formatter
) {
  const cache = new Map<string, Formatter>();
  return (locale: string | undefined, options: Options): Formatter => {
    const key = JSON.stringify([locale, options]);
    const cached = cache.get(key);
    if (cached) return cached;

    const formatter = new Constructor(locale, options);
    if (cache.size >= 64) cache.delete(cache.keys().next().value!);
    cache.set(key, formatter);
    return formatter;
  };
}

export const numberFormatter = cachedFormatter<
  Intl.NumberFormatOptions,
  Intl.NumberFormat
>(Intl.NumberFormat);
export const dateTimeFormatter = cachedFormatter<
  Intl.DateTimeFormatOptions,
  Intl.DateTimeFormat
>(Intl.DateTimeFormat);
