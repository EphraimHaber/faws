import * as React from "react";

import { Button } from "~/components/ui/button";
import { CertificateTrustDialog } from "~/features/trust/CertificateTrustDialog";
import { untrustedEndpoint } from "~/lib/errorCause";

/**
 * The way out of a certificate nobody vouched for, small enough for a table
 * cell. Takes a refusal, or the cause of a push that failed after it began.
 */
export function ReviewCertificate({ error }: { error: unknown }) {
  const [open, setOpen] = React.useState(false);
  const endpoint = untrustedEndpoint(error) ?? untrustedEndpoint({ data: { cause: error } });
  if (!endpoint) return null;
  return (
    <>
      <Button size="xs" type="button" onClick={() => setOpen(true)}>
        Review certificate
      </Button>
      {open ? (
        <CertificateTrustDialog
          {...(endpoint.host ? { host: endpoint.host, port: endpoint.port } : {})}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}
