/** Report metadata only; never execute an environment value as a command. */
function sourceRevision(env = process.env) {
  const revision = env.CI_COMMIT_SHA || env.AI_INTAKE_SOURCE_REVISION;
  return typeof revision === 'string' &&
    /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(revision)
    ? revision.toLowerCase()
    : 'unknown';
}

module.exports = { sourceRevision };
