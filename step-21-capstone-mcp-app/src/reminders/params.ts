// What a run is given. A Workflow's type parameter checks nothing at run time, so
// the run checks this schema itself.

import { z } from "zod";
import { tenantEnvelopeSchema } from "../tenant/names";

export const reminderParamsSchema = z.strictObject({
  v: z.literal(1),
  // Whose order it is, and who raised it. No role: a run looks up the managers
  // again before every email.
  tenant: tenantEnvelopeSchema,
  orderNo: z.string().regex(/^PO-\d{6}-[0-9A-Z]{5}$/),
});
export type ReminderParams = z.infer<typeof reminderParamsSchema>;

// Sent to a run when its order changes, so it stops waiting and looks again. It
// carries nothing: the run reads the order itself.
export const ORDER_CHANGED = "order-changed";
