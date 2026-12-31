import { events } from './executor-rollout.mjs';
import { gcpSend } from './infra-observability.mjs';
try {
  const send = gcpSend();
  const base =
    'https://run.googleapis.com/v2/projects/declutrmail-ai-prod/locations/us-central1/services/declutrmail-api';
  const service = await send(base);
  const live = service.trafficStatuses?.filter((t) => t.percent === 100);
  if (live?.length !== 1) throw Error();
  const name = live[0].revision;
  const records = await events(
    name,
    Date.now() - 600000,
    ['billing.checkout_recovery.completed'],
    send,
  );
  if (!records.some((e) => e.mode === 'request' || e.mode === 'verify')) throw Error();
  console.log('Recent checkout recovery confirmed');
} catch {
  console.error(
    '::error::Cannot confirm checkout recovery in the last ten minutes. Inspect worker identity and API recovery before release.',
  );
  process.exitCode = 1;
}
