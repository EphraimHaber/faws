import type { PackageEcosystem } from "@faws/contracts";
import { create } from "zustand";

/** What has been chosen on the publish page, kept while you look at something else. */
export interface PublishDraft {
  /** Where each kind of package goes; the only saved registry for it when absent. */
  readonly registries: Partial<Record<PackageEcosystem, string>>;
  /** Packages sent somewhere other than the rest of their kind. */
  readonly overrides: Readonly<Record<string, string>>;
  readonly selected: ReadonlySet<string>;
}

export const usePublishDraft = create<PublishDraft>(() => ({
  registries: {},
  overrides: {},
  selected: new Set(),
}));
