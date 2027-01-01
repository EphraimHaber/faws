import type * as React from "react";

import { cn } from "~/lib/utils";

/** The house select, for a toolbar or a table cell rather than a form. */
export function Select({ className, ...props }: React.ComponentProps<"select">) {
  return (
    <select
      className={cn(
        "h-7 rounded-md border border-border bg-card/60 px-2 text-[12px] text-foreground focus:border-primary/50 focus:ring-2 focus:ring-primary/15 focus:outline-none",
        className,
      )}
      {...props}
    />
  );
}
