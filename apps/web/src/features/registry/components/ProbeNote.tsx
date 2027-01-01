import { CircleCheck, ShieldAlert } from "lucide-react";
import type * as React from "react";

import { FormError } from "~/components/form";

import { ReviewCertificate } from "./ReviewCertificate";

export function ProbeNote({ children }: { children: React.ReactNode }) {
  return (
    <p className="flex items-start gap-2 rounded-md border border-success/35 bg-success/8 px-2.5 py-2 text-[11.5px]">
      <CircleCheck className="mt-px size-3.5 shrink-0 text-success" strokeWidth={1.7} />
      <span>{children}</span>
    </p>
  );
}

export function PlainHttpWarning() {
  return (
    <p className="flex items-start gap-2 rounded-md border border-warning/35 bg-warning/8 px-2.5 py-2 text-[11.5px]">
      <ShieldAlert className="mt-px size-3.5 shrink-0 text-warning" strokeWidth={1.7} />
      The sign in and everything sent travel in plain text. Use this only for a registry on this
      machine or a network you control.
    </p>
  );
}

/** A refused certificate gets its way out; anything else is said as it is. */
export function RegistryError({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <div className="flex flex-col items-start gap-2">
      <FormError error={error} />
      <ReviewCertificate error={error} />
    </div>
  );
}
