import { CalendarClock, XCircle } from "lucide-react";
import { useState } from "react";

import { useGuestCancel, useGuestReschedule } from "../../hooks/use-bookings";
import { isApiError } from "../../lib/api";
import type { PublicBooking } from "../../lib/bookings";
import { toast } from "../../lib/toast";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";

/**
 * P3-03: the code alone reads a booking, but changing it needs the phone number on the
 * booking too. The server enforces the cutoff and the reschedule cap; this panel only
 * collects the confirmation details and shows the server's answer.
 */
export function GuestBookingActions({
  booking,
  onChanged,
}: {
  booking: PublicBooking;
  onChanged: () => void;
}) {
  const cancel = useGuestCancel();
  const reschedule = useGuestReschedule();
  const [phone, setPhone] = useState("");
  const [reason, setReason] = useState("");
  const [startDate, setStartDate] = useState(booking.startDate);
  const [endDate, setEndDate] = useState(booking.endDate);
  const [error, setError] = useState<unknown>(null);

  if (!booking.canCancel && !booking.canReschedule) {
    return null;
  }

  const pending = cancel.isPending || reschedule.isPending;
  const phoneReady = phone.trim() !== "";

  function handleCancel() {
    setError(null);
    cancel.mutate(
      {
        code: booking.code,
        phone,
        ...(reason.trim() === "" ? {} : { reason: reason.trim() }),
      },
      {
        onSuccess: () => {
          toast.success("Booking cancelled");
          onChanged();
        },
        onError: setError,
      },
    );
  }

  function handleReschedule(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    reschedule.mutate(
      {
        code: booking.code,
        phone,
        startDate,
        endDate,
        ...(reason.trim() === "" ? {} : { reason: reason.trim() }),
      },
      {
        onSuccess: () => {
          toast.success("Booking moved to the new dates");
          onChanged();
        },
        onError: setError,
      },
    );
  }

  return (
    <section
      className="mt-6 rounded-3xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6"
      aria-labelledby="guest-actions-heading"
    >
      <div className="flex items-start gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-700 ring-1 ring-brand-100">
          <CalendarClock aria-hidden="true" className="size-5" />
        </span>
        <div>
          <h2 id="guest-actions-heading" className="font-semibold text-slate-900">
            Change this booking
          </h2>
          <p className="mt-0.5 text-sm text-slate-600">
            Changes close {booking.cancellationCutoffHours} hours before the start date. Confirm
            with the phone number you booked with.
          </p>
        </div>
      </div>

      <div className="mt-5 grid gap-4 sm:grid-cols-2">
        <div>
          <Label htmlFor="guest-phone">Phone on the booking</Label>
          <Input
            id="guest-phone"
            value={phone}
            onChange={(event) => setPhone(event.target.value)}
            inputMode="tel"
            autoComplete="tel"
            placeholder="0712345678"
            className="mt-1.5 h-11"
          />
        </div>
        <div>
          <Label htmlFor="guest-reason">Reason (optional)</Label>
          <Textarea
            id="guest-reason"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            maxLength={500}
            placeholder="Plans changed"
            className="mt-1.5 min-h-11"
          />
        </div>
      </div>

      {error ? (
        <p className="mt-4 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">
          {isApiError(error) ? error.message : "That change could not be saved. Try again."}
        </p>
      ) : null}

      <div className="mt-5 grid gap-5 border-t border-slate-100 pt-5 lg:grid-cols-2">
        {booking.canCancel ? (
          <div>
            <h3 className="text-sm font-semibold text-slate-900">Cancel booking</h3>
            <p className="mt-1 text-xs leading-relaxed text-slate-500">
              This releases the held stock. A booking can only be cancelled once.
            </p>
            <Button
              type="button"
              variant="destructive"
              className="mt-3"
              disabled={!phoneReady || pending}
              isLoading={cancel.isPending}
              onClick={handleCancel}
            >
              <XCircle aria-hidden="true" className="size-4" />
              Cancel this booking
            </Button>
          </div>
        ) : null}

        {booking.canReschedule ? (
          <form onSubmit={handleReschedule}>
            <h3 className="text-sm font-semibold text-slate-900">Move the dates</h3>
            <p className="mt-1 text-xs leading-relaxed text-slate-500">
              Keep the same number of rental days.{" "}
              {booking.maxReschedules - booking.rescheduleCount} move
              {booking.maxReschedules - booking.rescheduleCount === 1 ? "" : "s"} left.
            </p>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <div>
                <Label htmlFor="guest-start">New start</Label>
                <Input
                  id="guest-start"
                  type="date"
                  value={startDate}
                  onChange={(event) => setStartDate(event.target.value)}
                  className="mt-1.5 h-11"
                />
              </div>
              <div>
                <Label htmlFor="guest-end">New end</Label>
                <Input
                  id="guest-end"
                  type="date"
                  value={endDate}
                  min={startDate}
                  onChange={(event) => setEndDate(event.target.value)}
                  className="mt-1.5 h-11"
                />
              </div>
            </div>
            <Button
              type="submit"
              variant="outline"
              className="mt-3"
              disabled={
                !phoneReady ||
                pending ||
                startDate === "" ||
                endDate === "" ||
                (startDate === booking.startDate && endDate === booking.endDate)
              }
              isLoading={reschedule.isPending}
            >
              Move booking
            </Button>
          </form>
        ) : null}
      </div>
    </section>
  );
}
