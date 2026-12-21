import { Calendar, KeyRound, Mail, ShieldCheck, UserRound } from "lucide-react";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";

import { PasswordInput } from "../../components/admin/PasswordInput";
import { Alert, AlertDescription, AlertTitle } from "../../components/ui/alert";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Label } from "../../components/ui/label";
import { useAdminSession, useChangePassword } from "../../hooks/use-auth";
import { useAdminSettings, useUpdateSettings } from "../../hooks/use-site";
import { isApiError } from "../../lib/api";
import {
  adminRoleLabel,
  changePasswordFormSchema,
  type ChangePasswordFormValues,
} from "../../lib/auth";
import { clearSession } from "../../lib/session";
import type { BookingRulesInput } from "../../lib/site";
import { toast } from "../../lib/toast";

type PasswordField = keyof ChangePasswordFormValues;

const emptyPasswords: ChangePasswordFormValues = {
  currentPassword: "",
  newPassword: "",
  confirmPassword: "",
};

const emptyRules: BookingRulesInput = {
  minNoticeHours: 0,
  sameDayCutoffHour: null,
};

export default function AdminSettingsPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const session = useAdminSession();
  const changePassword = useChangePassword();
  const settingsQuery = useAdminSettings();
  const updateSettings = useUpdateSettings();

  const [values, setValues] = useState(emptyPasswords);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<PasswordField, string>>>({});
  const [formError, setFormError] = useState<unknown>(null);
  const [rules, setRules] = useState<BookingRulesInput>(emptyRules);

  const admin = session.data;

  useEffect(() => {
    if (!settingsQuery.data) {
      return;
    }
    setRules({
      minNoticeHours: settingsQuery.data.minNoticeHours,
      sameDayCutoffHour: settingsQuery.data.sameDayCutoffHour,
    });
  }, [settingsQuery.data]);

  function updateField(field: PasswordField, value: string) {
    setValues((current) => ({ ...current, [field]: value }));
    setFieldErrors((current) => ({ ...current, [field]: undefined }));
    setFormError(null);
    if (changePassword.error) {
      changePassword.reset();
    }
  }

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);

    const parsed = changePasswordFormSchema.safeParse(values);
    if (!parsed.success) {
      const nextErrors: Partial<Record<PasswordField, string>> = {};
      for (const [field, messages] of Object.entries(parsed.error.flatten().fieldErrors)) {
        if (messages?.[0]) {
          nextErrors[field as PasswordField] = messages[0];
        }
      }
      setFieldErrors(nextErrors);
      return;
    }

    changePassword.mutate(
      {
        currentPassword: parsed.data.currentPassword,
        newPassword: parsed.data.newPassword,
      },
      {
        onSuccess: () => {
          setValues(emptyPasswords);
          setFieldErrors({});
          toast.success("Password updated", {
            description: "Use your new password the next time you sign in.",
          });
        },
        onError: (error) => {
          if (isApiError(error) && error.status === 401) {
            clearSession(queryClient);
            navigate("/admin/login", { replace: true });
            return;
          }
          setFormError(error);
        },
      },
    );
  }

  function handleRulesSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (updateSettings.error) {
      updateSettings.reset();
    }

    updateSettings.mutate(rules, {
      onSuccess: () => {
        toast.success("Booking rules saved", {
          description: "New bookings now follow the updated notice and cutoff settings.",
        });
      },
    });
  }

  return (
    <div className="mx-auto max-w-4xl">
      <div className="rounded-3xl bg-linear-to-br from-brand-50 via-white to-blush-50 p-6 ring-1 ring-blush-100 sm:p-8">
        <p className="inline-flex items-center gap-2 rounded-full bg-white px-3 py-1 text-xs font-semibold uppercase tracking-[0.18em] text-brand-700 ring-1 ring-brand-100">
          <ShieldCheck aria-hidden="true" className="size-3.5" />
          Account and security
        </p>
        <h1 className="mt-4 text-3xl font-bold tracking-tight text-slate-900">Settings</h1>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-slate-600">
          Review the account behind this session and change the password used to sign in.
        </p>
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-[320px_minmax(0,1fr)] lg:items-start">
        <section
          className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"
          aria-labelledby="admin-account-heading"
        >
          <h2 id="admin-account-heading" className="text-sm font-semibold text-slate-900">
            Signed-in account
          </h2>
          <div className="mt-4 flex items-center gap-3">
            <span className="grid size-12 shrink-0 place-items-center rounded-2xl bg-brand-700 text-lg font-bold text-white">
              {(admin?.name?.trim() || admin?.email || "A").slice(0, 1).toUpperCase()}
            </span>
            <div className="min-w-0">
              <p className="truncate font-semibold text-slate-900">
                {admin?.name?.trim() || "Bounciellepartyevents admin"}
              </p>
              <Badge variant="outline" className="mt-1">
                {adminRoleLabel(admin?.role)}
              </Badge>
            </div>
          </div>

          <dl className="mt-5 space-y-3 border-t border-slate-100 pt-4 text-sm">
            <div className="flex items-start gap-2.5">
              <Mail aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-brand-700" />
              <div className="min-w-0">
                <dt className="text-xs text-slate-500">Email</dt>
                <dd className="truncate font-medium text-slate-800">{admin?.email ?? "—"}</dd>
              </div>
            </div>
            <div className="flex items-start gap-2.5">
              <UserRound aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-brand-700" />
              <div>
                <dt className="text-xs text-slate-500">Access level</dt>
                <dd className="font-medium text-slate-800">{adminRoleLabel(admin?.role)}</dd>
              </div>
            </div>
            <div className="flex items-start gap-2.5">
              <ShieldCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-brand-700" />
              <div>
                <dt className="text-xs text-slate-500">Session</dt>
                <dd className="font-medium text-slate-800">Protected by an http-only cookie</dd>
              </div>
            </div>
          </dl>
        </section>

        <section
          className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6"
          aria-labelledby="change-password-heading"
        >
          <div className="flex items-start gap-3">
            <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-blush-50 text-blush-700 ring-1 ring-blush-100">
              <KeyRound aria-hidden="true" className="size-5" />
            </span>
            <div>
              <h2 id="change-password-heading" className="font-semibold text-slate-900">
                Change password
              </h2>
              <p className="mt-0.5 text-sm text-slate-600">
                Use at least 8 characters with uppercase, lowercase and a number. Choose something
                unique to this account.
              </p>
            </div>
          </div>

          {formError ? (
            <Alert variant="destructive" className="mt-5">
              <AlertTitle>
                {isApiError(formError) && formError.status === 400
                  ? "Password not changed"
                  : "Could not update the password"}
              </AlertTitle>
              <AlertDescription>
                {isApiError(formError) ? formError.message : "Check your connection and try again."}
              </AlertDescription>
            </Alert>
          ) : null}

          <form onSubmit={handleSubmit} className="mt-5 space-y-4" noValidate>
            <PasswordField
              id="current-password"
              label="Current password"
              value={values.currentPassword}
              onChange={(value) => updateField("currentPassword", value)}
              autoComplete="current-password"
              error={fieldErrors.currentPassword}
            />
            <PasswordField
              id="new-password"
              label="New password"
              value={values.newPassword}
              onChange={(value) => updateField("newPassword", value)}
              autoComplete="new-password"
              error={fieldErrors.newPassword}
            />
            <PasswordField
              id="confirm-password"
              label="Confirm new password"
              value={values.confirmPassword}
              onChange={(value) => updateField("confirmPassword", value)}
              autoComplete="new-password"
              error={fieldErrors.confirmPassword}
            />

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
              <p className="text-xs leading-relaxed text-slate-500">
                You stay signed in on this device; every other session is signed out.
              </p>
              <Button type="submit" isLoading={changePassword.isPending}>
                {changePassword.isPending ? "Updating…" : "Update password"}
              </Button>
            </div>
          </form>
        </section>
      </div>

      <section
        className="mt-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6"
        aria-labelledby="booking-rules-heading"
      >
        <div className="flex items-start gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-700 ring-1 ring-brand-100">
            <Calendar aria-hidden="true" className="size-5" />
          </span>
          <div>
            <h2 id="booking-rules-heading" className="font-semibold text-slate-900">
              Booking rules
            </h2>
            <p className="mt-0.5 text-sm text-slate-600">
              Control how far ahead customers must book. Both rules are off by default.
            </p>
          </div>
        </div>

        {settingsQuery.isError ? (
          <Alert variant="destructive" className="mt-5">
            <AlertTitle>Could not load booking rules</AlertTitle>
            <AlertDescription>
              {isApiError(settingsQuery.error)
                ? settingsQuery.error.message
                : "Check your connection and try again."}
            </AlertDescription>
          </Alert>
        ) : null}

        {updateSettings.isError ? (
          <Alert variant="destructive" className="mt-5">
            <AlertTitle>Booking rules not saved</AlertTitle>
            <AlertDescription>
              {isApiError(updateSettings.error)
                ? updateSettings.error.message
                : "Check your connection and try again."}
            </AlertDescription>
          </Alert>
        ) : null}

        <form onSubmit={handleRulesSubmit} className="mt-5 space-y-4" noValidate>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <Label htmlFor="min-notice-hours">Minimum notice hours</Label>
              <input
                id="min-notice-hours"
                type="number"
                min={0}
                max={720}
                step={1}
                value={rules.minNoticeHours}
                onChange={(event) =>
                  setRules((current) => ({
                    ...current,
                    minNoticeHours: event.target.valueAsNumber || 0,
                  }))
                }
                disabled={settingsQuery.isLoading}
                className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100 disabled:cursor-not-allowed disabled:bg-slate-50"
                aria-describedby="min-notice-hours-description"
              />
              <p id="min-notice-hours-description" className="mt-1.5 text-xs text-slate-500">
                Hours in advance a booking must start. Use 0 to allow same-day requests.
              </p>
            </div>

            <div>
              <Label htmlFor="same-day-cutoff-hour">Same-day cutoff hour</Label>
              <input
                id="same-day-cutoff-hour"
                type="number"
                min={0}
                max={23}
                step={1}
                value={rules.sameDayCutoffHour ?? ""}
                placeholder="Off"
                onChange={(event) =>
                  setRules((current) => ({
                    ...current,
                    sameDayCutoffHour: Number.isNaN(event.target.valueAsNumber)
                      ? null
                      : event.target.valueAsNumber,
                  }))
                }
                disabled={settingsQuery.isLoading}
                className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100 disabled:cursor-not-allowed disabled:bg-slate-50"
                aria-describedby="same-day-cutoff-hour-description"
              />
              <p id="same-day-cutoff-hour-description" className="mt-1.5 text-xs text-slate-500">
                Nairobi hour (0–23) after which next-day bookings are blocked. Leave empty to turn
                the cutoff off.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
            <p className="text-xs leading-relaxed text-slate-500">
              Changes apply to new quotes and bookings immediately.
            </p>
            <Button
              type="submit"
              isLoading={updateSettings.isPending}
              disabled={settingsQuery.isLoading}
            >
              {updateSettings.isPending ? "Saving…" : "Save booking rules"}
            </Button>
          </div>
        </form>
      </section>
    </div>
  );
}

function PasswordField({
  id,
  label,
  value,
  onChange,
  autoComplete,
  error,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete: string;
  error?: string;
}) {
  return (
    <div>
      <Label htmlFor={id}>{label}</Label>
      <PasswordInput
        id={id}
        label={label.toLowerCase()}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        autoComplete={autoComplete}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? `${id}-error` : undefined}
        className="mt-1.5 h-11"
      />
      {error ? (
        <p id={`${id}-error`} className="mt-1.5 text-xs font-medium text-red-600">
          {error}
        </p>
      ) : null}
    </div>
  );
}
