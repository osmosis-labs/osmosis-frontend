/** Object instance capable of processing memoized data via user input. */
export interface DataProcessor<TData> {
  process: (input: string) => TData;
}
