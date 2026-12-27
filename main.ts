import { copyFile, mkdir, access } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

// Sandbox entry point: copy the operator-created bind artifact without network access.
export async function copyPredicted(source = process.env.PREDICTED_SOURCE_PATH || '/bot/PREDICTED.json', destination = process.env.PREDICTED_OUTPUT_PATH || '/output/PREDICTED.json') {
  let input = source;
  try { await access(input); }
  catch {
    const local = resolve('./PREDICTED.json');
    try { await access(local); input = local; }
    catch { return false; }
  }
  await mkdir(dirname(destination), { recursive: true });
  await copyFile(input, destination);
  return true;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  copyPredicted().then((copied) => {
    if (!copied) console.log(JSON.stringify({ event: 'predicted_artifact_missing' }));
  }).catch((error) => {
    console.error(JSON.stringify({ event: 'copy_error', message: error.message }));
    process.exitCode = 1;
  });
}
