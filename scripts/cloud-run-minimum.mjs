import { inspect } from './release-pool.mjs';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

function describe(type, name, region) {
  return JSON.parse(
    execFileSync(
      'gcloud',
      [
        'run',
        type,
        'describe',
        name,
        '--region=' + region,
        '--project=declutrmail-ai-prod',
        '--quiet',
        type === 'services'
          ? '--format=json(metadata.generation,metadata.annotations,status.traffic,status.observedGeneration,status.conditions)'
          : '--format=json(metadata.name,metadata.annotations)',
      ],
      { encoding: 'utf8', timeout: 60000, stdio: ['ignore', 'pipe', 'pipe'] },
    ),
  );
}

// No tag cleanup here. An old worker can be consuming queued jobs even if its
// HTTP share is unset. Operators must check ownership and drain it first.
export async function verifyMinimum(role, after, read = describe) {
  if (!['api', 'worker'].includes(role)) throw new Error('Unexpected role');
  const name = 'declutrmail-' + role;
  const region = role === 'worker' ? 'us-west1' : 'us-central1';
  const { metadata, status } = await read('services', name, region);
  const entries = status?.traffic;
  const target = entries?.[0];
  if (
    !metadata?.generation ||
    metadata.generation !== status?.observedGeneration ||
    !status.conditions?.some((c) => c.type === 'Ready' && c.status === 'True') ||
    !Array.isArray(entries) ||
    entries.length !== 1 ||
    target?.percent !== 100 ||
    target.tag ||
    !new RegExp('^' + name + '-[a-z0-9-]+$').test(target.revisionName)
  )
    throw new Error('Unexpected routing');
  const scale = metadata.annotations?.['run.googleapis.com/scalingMode'];
  if (scale && scale !== 'automatic') throw new Error('Unexpected scaling mode');
  if (!after) return;
  const revision = await read('revisions', target.revisionName, region);
  const settings = revision.metadata?.annotations;
  if (
    revision.metadata?.name !== target.revisionName ||
    metadata.annotations?.['run.googleapis.com/minScale'] !== '1' ||
    (settings?.['autoscaling.knative.dev/minScale'] ?? '0') !== '0' ||
    settings?.['autoscaling.knative.dev/maxScale'] !== (role === 'worker' ? '1' : '3') ||
    (settings?.['run.googleapis.com/cpu-throttling'] ?? 'true') !==
      (role === 'worker' ? 'false' : 'true')
  )
    throw new Error('Unexpected resource allocation');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const mode = process.argv[2];
  if (!['before', 'after'].includes(mode)) throw new Error('Expected before or after');
  for (const role of ['api', 'worker']) {
    try {
      if (role === 'worker') {
        const live = await inspect();
        if (mode === 'after' && !live.revision) throw Error('Pool not active');
      } else await verifyMinimum(role, mode === 'after');
      console.log(role + ' ' + mode + ' deployment checks passed');
    } catch {
      console.error(
        '::error::Could not confirm ' +
          role +
          ' ' +
          mode +
          ' deployment. Inspect readiness, traffic tags, scaling and CPU allocation.',
      );
      process.exitCode = 1;
    }
  }
}
