/**
 * Raw data of the Windsports app (arch-epic E02, Spike S3): one CSV in the app's bucket in this
 * account, not managed by the du- stacks. The usage-figures job may only GetObject this object (AD-24);
 * windsports-ingest appends to it while the CSV is still written (E06-REQ-07, E06-REQ-14).
 * The bucket name lives only here; do not repeat it in tickets, plans, docs or logs.
 * This file has no CDK import, so scripts (windsports/scripts) can import it too.
 */
export const WINDSPORTS_RAW = { bucketName: 'windsports', key: 'daten.csv' } as const;
