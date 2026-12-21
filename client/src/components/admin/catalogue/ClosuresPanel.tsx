import { CalendarOff, Trash2 } from "lucide-react";
import { useState, type FormEvent } from "react";

import {
  useAdminClosures,
  useDeleteClosure,
  useSaveClosure,
} from "../../../hooks/use-admin-catalogue";
import type { AdminClosure } from "../../../lib/admin-catalogue";
import { isApiError } from "../../../lib/api";
import { formatLongDate, todayCalendarDate } from "../../../lib/dates";
import { toast } from "../../../lib/toast";
import { Button } from "../../ui/button";
import { ErrorState } from "../../ui/error-state";
import { Input } from "../../ui/input";
import { Label } from "../../ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../../ui/table";
import { CatalogueTableSkeleton, EmptyCatalogueState } from "./shared";

/** P3-02: whole-day closures block every booking that overlaps them. */
export function ClosuresPanel() {
  const closures = useAdminClosures();
  const save = useSaveClosure();
  const remove = useDeleteClosure();
  const today = todayCalendarDate();
  const [startDate, setStartDate] = useState(today);
  const [endDate, setEndDate] = useState(today);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [deleting, setDeleting] = useState<string | null>(null);

  const rows = closures.data ?? [];

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    save.mutate(
      { startDate, endDate, reason: reason.trim() },
      {
        onSuccess: () => {
          toast.success("Closure saved");
          setReason("");
        },
        onError: setError,
      },
    );
  }

  function handleDelete(closure: AdminClosure) {
    if (deleting !== closure.id) {
      setDeleting(closure.id);
      return;
    }
    setError(null);
    remove.mutate(closure.id, {
      onSuccess: () => {
        toast.success("Closure removed");
        setDeleting(null);
      },
      onError: (deleteError) => {
        setDeleting(null);
        setError(deleteError);
      },
    });
  }

  return (
    <section aria-labelledby="closures-heading">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="closures-heading" className="text-lg font-semibold text-slate-900">
            Closed days
          </h2>
          <p className="mt-1 max-w-2xl text-sm leading-relaxed text-slate-600">
            Holidays and rest days. Any booking range that overlaps a closure is refused, even when
            every item is free.
          </p>
        </div>
      </div>

      <form
        onSubmit={submit}
        className="mt-5 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"
      >
        <div className="grid gap-3 sm:grid-cols-[1fr_1fr_2fr_auto] sm:items-end">
          <div>
            <Label htmlFor="closure-start">First day</Label>
            <Input
              id="closure-start"
              type="date"
              value={startDate}
              onChange={(event) => setStartDate(event.target.value)}
              className="mt-1.5 h-10"
            />
          </div>
          <div>
            <Label htmlFor="closure-end">Last day</Label>
            <Input
              id="closure-end"
              type="date"
              value={endDate}
              min={startDate}
              onChange={(event) => setEndDate(event.target.value)}
              className="mt-1.5 h-10"
            />
          </div>
          <div>
            <Label htmlFor="closure-reason">Reason</Label>
            <Input
              id="closure-reason"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              maxLength={200}
              placeholder="e.g. Christmas Day"
              className="mt-1.5 h-10"
            />
          </div>
          <Button
            type="submit"
            disabled={reason.trim() === "" || startDate === "" || endDate === ""}
            isLoading={save.isPending}
          >
            Close these days
          </Button>
        </div>
        {error ? (
          <p className="mt-3 rounded-lg border border-red-200 bg-red-50 p-2.5 text-sm text-red-800">
            {isApiError(error) ? error.message : "That closure could not be saved."}
          </p>
        ) : null}
      </form>

      {closures.isPending ? (
        <CatalogueTableSkeleton columns={3} />
      ) : closures.isError ? (
        <div className="mt-5">
          <ErrorState
            error={closures.error}
            title="Could not load closures"
            onRetry={() => void closures.refetch()}
            isRetrying={closures.isFetching}
          />
        </div>
      ) : rows.length === 0 ? (
        <EmptyCatalogueState
          icon={CalendarOff}
          title="No closed days"
          description="The business is currently bookable every day. Add a closure when you need a day off."
        />
      ) : (
        <div className="mt-5 rounded-2xl border border-slate-200 bg-white shadow-sm">
          <Table className="min-w-[640px]">
            <TableHeader>
              <TableRow className="bg-slate-50/70">
                <TableHead>Dates</TableHead>
                <TableHead>Reason</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((closure) => (
                <TableRow key={closure.id}>
                  <TableCell>
                    <div className="flex items-center gap-3">
                      <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-slate-100 text-slate-600 ring-1 ring-slate-200">
                        <CalendarOff aria-hidden="true" className="size-5" />
                      </span>
                      <div>
                        <p className="text-sm font-medium text-slate-900">
                          {formatLongDate(closure.startDate)}
                        </p>
                        <p className="text-xs text-slate-500">
                          {closure.startDate === closure.endDate
                            ? "One day"
                            : `to ${formatLongDate(closure.endDate)}`}
                        </p>
                      </div>
                    </div>
                  </TableCell>
                  <TableCell>
                    <p className="max-w-md text-sm text-slate-700">{closure.reason}</p>
                  </TableCell>
                  <TableCell className="text-right">
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className={deleting === closure.id ? "text-red-700" : undefined}
                      disabled={remove.isPending}
                      onClick={() => handleDelete(closure)}
                      aria-label={
                        deleting === closure.id
                          ? `Confirm removing the closure on ${closure.startDate}`
                          : `Remove the closure on ${closure.startDate}`
                      }
                    >
                      <Trash2 aria-hidden="true" className="size-3.5" />
                      {deleting === closure.id ? "Confirm remove" : "Remove"}
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </section>
  );
}
