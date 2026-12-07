import { Link } from "@tanstack/react-router";
import { Warehouse } from "lucide-react";

import { Panel } from "~/components/ui/panel";
import { textActionClass } from "~/components/ui/text-action";

/** What a Storage page shows before any endpoint is saved. */
export function NoEndpoint() {
  return (
    <Panel className="flex-1">
      <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-14 text-center">
        <Warehouse className="size-6 text-muted-foreground/45" strokeWidth={1.6} aria-hidden />
        <p className="text-[13px] text-foreground">No storage endpoint saved yet</p>
        <p className="max-w-sm text-[12px] text-muted-foreground">
          Add a MinIO, Ceph, Garage or NAS endpoint and its buckets show up here, with or without
          AWS.
        </p>
        <Link to="/storage/endpoints" className={textActionClass}>
          add an endpoint
        </Link>
      </div>
    </Panel>
  );
}
