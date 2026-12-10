import { ConnectionsList } from "~/features/postgres/components/ConnectionsList";

export function DatabasesPage() {
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto">
      <ConnectionsList />
    </div>
  );
}
