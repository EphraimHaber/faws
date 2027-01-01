import { Link } from "@tanstack/react-router";
import { Plug } from "lucide-react";

import { EmptyState } from "~/components/ui/empty";
import { Panel } from "~/components/ui/panel";
import { textActionClass } from "~/components/ui/text-action";

export function NoRegistry({ what }: { what: "container" | "package" }) {
  return (
    <Panel className="flex-1">
      <EmptyState
        icon={Plug}
        title={`No ${what} registries yet`}
        hint={
          <Link
            to={what === "container" ? "/registry/registries" : "/packages/registries"}
            className={textActionClass}
          >
            Add one to look at what it holds
          </Link>
        }
      />
    </Panel>
  );
}
