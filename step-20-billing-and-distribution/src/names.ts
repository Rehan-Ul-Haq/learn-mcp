// The names of this Worker's queues and Workflow, worked out from its own name
// (the WORKER_NAME setting). Staging and production run this same code, so they
// can't be typed in: a staging Worker that looked for production's queue names
// would not recognise its own messages.
//
// cloudflare.config.ts declares the same names, in its own words. It can't
// import this file: `cf dev` refuses to serve the Worker any file the config
// uses. test/config.test.ts and scripts/check-environments.ts compare the two,
// so they can't drift apart.

export function namesFor(worker: string) {
  return {
    // Step 12: bulk imports, and the messages that ran out of tries.
    importQueue: `${worker}-order-imports`,
    importDeadLetters: `${worker}-order-imports-dlq`,
    // Step 15: events to deliver, and the ones that ran out of tries.
    eventQueue: `${worker}-events`,
    eventDeadLetters: `${worker}-events-dlq`,
    // Step 13: the sales report Workflow.
    salesReportWorkflow: `${worker}-sales-report`,
  };
}
