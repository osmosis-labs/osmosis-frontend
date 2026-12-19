import { useQuery } from "@tanstack/react-query";

import { useTRPC } from "~/utils/trpc";

const getAprDateRange = () => {
  // average Numia's daily APR over the last 30 days
  // end date is current day, start date is 30 days beforehand
  const currentDate = new Date();
  const endDate = currentDate.toISOString().split("T")[0]; // Format as 'YYYY-MM-DD'
  currentDate.setDate(currentDate.getDate() - 30); // Set to 30 days before
  const startDate = currentDate.toISOString().split("T")[0]; // Format as 'YYYY-MM-DD'
  return { startDate, endDate };
};

export function useGetApr() {
  const api = useTRPC();
  const { startDate, endDate } = getAprDateRange();

  // Undefined when the APR is unavailable, so it isn't shown as 0%.
  const { data: stakingAPR, isLoading: isLoadingApr } = useQuery(
    api.edge.staking.getApr.queryOptions({
      startDate,
      endDate,
    })
  );

  return { stakingAPR, isLoadingApr };
}
