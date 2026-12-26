// Refreshes the snapshot of Garmin device names (shared/src/garmin-devices-data.ts) from the device list of
// the Connect IQ store. Run by hand, then review the diff and commit it like code:
//
//   npm run update-garmin-devices -w shared
//
// Only a GET to the public store list, no credentials, no data of ours is sent. Exit codes: 0 written,
// 1 fetch or check failed (snapshot unchanged).
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { deviceDataSource, GARMIN_DEVICE_TYPES_URL, parseDeviceTypes } from '../src/garmin-devices.ts';

const target = fileURLToPath(new URL('../src/garmin-devices-data.ts', import.meta.url));

try {
  const response = await fetch(GARMIN_DEVICE_TYPES_URL, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`HTTP_${response.status}`);
  const entries = parseDeviceTypes(await response.json());
  const fetchedOn = new Date().toISOString().slice(0, 10);
  writeFileSync(target, deviceDataSource(entries, fetchedOn), 'utf8');
  console.log(`geschrieben: ${entries.length} Geräte (${fetchedOn}) nach src/garmin-devices-data.ts`);
} catch (error) {
  console.error(`Abbruch, nichts geschrieben: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
