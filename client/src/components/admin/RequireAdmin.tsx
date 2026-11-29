import { useEffect } from "react";
import { Navigate, Outlet, useLocation } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";

import { useAdminSession } from "../../hooks/use-auth";
import { isApiError } from "../../lib/api";
import { queryKeys } from "../../lib/query-keys";
import { ErrorState } from "../ui/error-state";
import { AdminSessionLoading } from "./AdminSessionLoading";

/**
 * The only place guarded admin routes are allowed through. A missing cookie, an expired
 * token and a deleted admin are all a 401 from `/auth/me`, so they all land on login with
 * the attempted admin URL kept in router state.
 */
export function RequireAdmin() {
  const location = useLocation();
  const queryClient = useQueryClient();
  const session = useAdminSession();

  useEffect(() => {
    function handleUnauthorized() {
      // Drop stale booking/payment data before the session check redirects to login.
      queryClient.removeQueries({
        predicate: (query) => query.queryKey[0] === "admin" && query.queryKey[1] !== "me",
      });
      void queryClient.invalidateQueries({ queryKey: queryKeys.admin.me() });
    }

    window.addEventListener("partyplay:unauthorized", handleUnauthorized);
    return () => window.removeEventListener("partyplay:unauthorized", handleUnauthorized);
  }, [queryClient]);

  if (session.isPending) {
    return <AdminSessionLoading />;
  }

  if (session.isError) {
    if (isApiError(session.error) && session.error.status === 401) {
      return <Navigate to="/admin/login" replace state={{ from: location }} />;
    }

    return (
      <div className="grid min-h-screen place-items-center bg-slate-100 px-4">
        <div className="w-full max-w-lg">
          <ErrorState
            title="The admin session could not be checked"
            error={session.error}
            onRetry={() => void session.refetch()}
            isRetrying={session.isFetching}
          />
        </div>
      </div>
    );
  }

  if (!session.data) {
    return <Navigate to="/admin/login" replace state={{ from: location }} />;
  }

  return <Outlet />;
}
