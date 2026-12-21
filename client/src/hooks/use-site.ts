import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiFetch } from "../lib/api";
import { queryKeys } from "../lib/query-keys";
import type { AdminSiteSettings, BookingRulesInput, SiteSettings } from "../lib/site";

/**
 * Site settings change rarely, so the shell shares one cached copy for five minutes.
 * Retry behaviour comes from the shared QueryClient: no retry on 4xx, one on 5xx.
 */
export function useSite() {
  return useQuery({
    queryKey: queryKeys.site(),
    queryFn: async () => (await apiFetch<SiteSettings>("/api/site")).data,
    staleTime: 5 * 60 * 1000,
  });
}

/** The admin copy includes operational fields (hold window, lead time) the public row hides. */
export function useAdminSettings() {
  return useQuery({
    queryKey: queryKeys.admin.settings(),
    queryFn: async () => (await apiFetch<AdminSiteSettings>("/api/admin/settings")).data,
  });
}

export function useUpdateSettings() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (input: BookingRulesInput) =>
      (
        await apiFetch<AdminSiteSettings>("/api/admin/settings", {
          method: "PUT",
          body: JSON.stringify(input),
        })
      ).data,
    onSuccess: (settings) => {
      queryClient.setQueryData(queryKeys.admin.settings(), settings);
      void queryClient.invalidateQueries({ queryKey: queryKeys.site() });
    },
  });
}
