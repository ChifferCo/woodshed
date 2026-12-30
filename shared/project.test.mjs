import { test } from 'node:test';
import { parseYaml } from './yamlLite.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { appNamed, checkoutDir, EMPTY_PROJECT, envFileKey, envFileKeys, envFileText, expandPath, exportLines, installationProjectFile, installsManifest, loadProject, neededDatabases, repoFileReason, parseProject, PROJECT_FIELDS, renderLine, repoOf, secretEnvName, unsetPlaceholders, usesOldOverridesName, usesVariable, writeEnvFiles } from './project.mjs';
import { fixtureApp, fixtureCheckout, fixtureProject, fixtureProjectFiles } from './projectFixture.mjs';

const SCRIPT = path.join(import.meta.dirname, 'project.mjs');

function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-project-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('a placeholder is its variable, empty when unset, and a `?` one leaves its line out when empty', () => {
  assert.equal(renderLine('PGHOST={{PGHOST}}', { PGHOST: 'db' }), 'PGHOST=db');
  assert.equal(renderLine('APP_TEST_DB={{PGDATABASE}}_test', {}), 'APP_TEST_DB=_test');
  assert.equal(renderLine('KEY={{KEY?}}', {}), null);
  assert.equal(renderLine('KEY={{KEY?}}', { KEY: 'k' }), 'KEY=k');
  assert.equal(renderLine('lower={{lower}}', { lower: 'x' }), 'lower={{lower}}', 'only capital names are placeholders');
});

test('the variables overrides need and the environment leaves empty are named once each, and a `?` one is not', () => {
  const lines = ['STORE={{STORE_URL}}', 'COPY={{STORE_URL}}/x', 'PDF={{PDF_URL}}', 'KEY={{KEY?}}', 'DB={{PGHOST}}'];
  assert.deepEqual(unsetPlaceholders(lines, { PGHOST: 'db', PDF_URL: '' }), ['STORE_URL', 'PDF_URL']);
  assert.deepEqual(unsetPlaceholders(lines, { PGHOST: 'db', PDF_URL: 'p', STORE_URL: 's' }), []);
});

test('an env file is the secret, the owner\'s own lines, then the project\'s, so the project\'s win', () => {
  assert.equal(envFileText({ base: 'A=1', own: 'B=2', overrides: ['A={{X}}', 'K={{K?}}'], env: { X: '3' } }),
    'A=1\n\n# Your own lines, from My settings\nB=2\n\n# Woodshed overrides\nA=3\n');
  assert.equal(envFileText({ base: '', own: '', overrides: [], env: {} }), '\n\n# Woodshed overrides\n\n');
});

test('an env file\'s defaults come first, so the secret\'s text, the owner\'s lines and the project\'s lines replace them', () => {
  assert.equal(envFileText({ defaults: ['A=0', 'D=0'], base: 'A=1', own: 'B=2', overrides: ['A={{X}}'], env: { X: '3' } }),
    '# From the repo (.woodshed/project.yaml)\nA=0\nD=0\n\n# From this installation\nA=1\n\n# Your own lines, from My settings\nB=2\n\n# Woodshed overrides\nA=3\n');
  assert.equal(envFileText({ defaults: [], base: 'A=1', own: '', overrides: [], env: {} }), envFileText({ base: 'A=1', own: '', overrides: [], env: {} }));
});

test('an env file\'s key is its secret, or else its path as a name, and two files share one only by naming one secret', () => {
  assert.equal(envFileKey({ path: 'web/.env.local', secret: null }), 'web-env-local');
  assert.equal(envFileKey({ path: 'API/Config/.ENV', secret: null }), 'api-config-env');
  assert.equal(envFileKey({ path: '.env', secret: null }), 'env', 'never a name starting with a dot, which the local store refuses');
  assert.equal(envFileKey({ path: 'web/.env.local', secret: 'web-env' }), 'web-env');
  const read = (envFiles) => parseProject({ version: 1, envFiles }).envFiles;
  assert.deepEqual(read([{ path: 'web/.env.local' }, { path: 'api/.env', secret: 'api-env' }]).map((f) => f.key), ['web-env-local', 'api-env']);
  assert.throws(() => read([{ path: 'web/.env.local' }, { path: 'web-env.local' }]),
    /envFiles\[0\] \(web\/\.env\.local\) and envFiles\[1\] \(web-env\.local\) both have the key web-env-local: give one a secret, or give both the same secret to share its values$/);
  const shared = read([{ path: 'api/.env', secret: 'app-env', defaults: ['PORT=8080'] }, { path: 'worker/.env', secret: 'app-env', overrides: ['ROLE=worker'] }]);
  assert.deepEqual(shared.map((f) => [f.path, f.key, f.defaults, f.overrides]), [['api/.env', 'app-env', ['PORT=8080'], []], ['worker/.env', 'app-env', [], ['ROLE=worker']]],
    'two files naming one secret share its key, each keeping its own defaults and overrides');
  assert.deepEqual(envFileKeys([...shared, { path: 'web/.env', key: 'web-env' }]), [{ key: 'app-env', paths: ['api/.env', 'worker/.env'] }, { key: 'web-env', paths: ['web/.env'] }]);
  assert.throws(() => read([{ path: 'api/.env' }, { path: 'web/.env', secret: 'api-env' }]), /envFiles\[0\] \(api\/\.env\) and envFiles\[1\] \(web\/\.env\) both have the key api-env/,
    'a secret and a key made from a path are one name');
  assert.throws(() => read([{ path: '---' }]), /whose path makes no key: give it a secret/);
});

test('lines is the deprecated name of overrides: read the same, and a file with both is refused', () => {
  const read = (file) => parseProject({ version: 1, envFiles: [{ path: 'api/.env', secret: 'api-env', ...file }] }).envFiles[0];
  const overrides = read({ overrides: ['DB={{PGHOST}}', 'KEY={{KEY?}}'] });
  const lines = read({ lines: ['DB={{PGHOST}}', 'KEY={{KEY?}}'] });
  assert.deepEqual(lines, overrides);
  assert.deepEqual(overrides, { path: 'api/.env', secret: 'api-env', key: 'api-env', defaults: [], overrides: ['DB={{PGHOST}}', 'KEY={{KEY?}}'] });
  assert.equal(usesOldOverridesName(lines), true);
  assert.equal(usesOldOverridesName(overrides), false);
  assert.equal(usesOldOverridesName(read({})), false);
  assert.throws(() => read({ overrides: ['A=1'], lines: ['A=2'] }), /envFiles\[0\] has both overrides and lines, its old name: keep overrides alone/);
  assert.throws(() => read({ lines: 'A=1' }), /envFiles\[0\]\.lines must be a list/, 'a problem names the field as it was written');
  assert.throws(() => read({ overrides: 'A=1' }), /envFiles\[0\]\.overrides must be a list/);
});

test('an env file a caller built itself is written from lines, the deprecated name, as from overrides', (t) => {
  const write = (file) => {
    const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-hand-built-'));
    t.after(() => fs.rmSync(repoDir, { recursive: true, force: true }));
    const settings = { envFiles: { 'api-env': { installation: 'A=1', personal: null } } };
    const [written] = writeEnvFiles({ project: { env: {}, envFiles: [{ key: 'api-env', ...file }] }, repoDir, env: { PGHOST: 'db' }, settings });
    return { written, text: fs.readFileSync(path.join(repoDir, 'api/.env'), 'utf8') };
  };
  const lines = write({ path: 'api/.env', secret: 'api-env', lines: ['DB={{PGHOST}}', 'STORE={{STORE_URL}}'] });
  assert.deepEqual(lines, write({ path: 'api/.env', secret: 'api-env', overrides: ['DB={{PGHOST}}', 'STORE={{STORE_URL}}'] }));
  assert.equal(lines.text, 'A=1\n\n# Woodshed overrides\nDB=db\nSTORE=\n');
  assert.deepEqual(lines.written.unset, ['STORE_URL']);
  assert.equal(write({ path: 'api/.env', secret: 'api-env' }).text, 'A=1\n\n# Woodshed overrides\n\n', 'neither is none');
  assert.equal(envFileText({ base: 'A=1', own: '', lines: ['B={{X}}'], env: { X: '2' } }), envFileText({ base: 'A=1', own: '', overrides: ['B={{X}}'], env: { X: '2' } }));
  assert.equal(usesVariable({ env: {}, envFiles: [{ path: 'a/.env', lines: ['R={{REDIS_URL}}'] }] }, 'REDIS_URL'), true);
  assert.equal(usesVariable({ env: {}, envFiles: [{ path: 'a/.env' }] }, 'REDIS_URL'), false);
});

test('defaults are plain NAME=value lines: a placeholder is the session\'s, in overrides', () => {
  const read = (file) => parseProject({ version: 1, envFiles: [{ path: 'api/.env', ...file }] }).envFiles[0];
  assert.deepEqual(read({ defaults: ['FEATURE_PREVIEW=true', '# A comment'] }).defaults, ['FEATURE_PREVIEW=true', '# A comment']);
  assert.deepEqual(read({}).defaults, [], 'none when left out');
  assert.throws(() => read({ defaults: ['DB={{PGHOST}}'] }), /envFiles\[0\]\.defaults\[0\] has a \{\{…\}\} placeholder: a default is plain text, and a line the session fills in goes in overrides/);
  assert.throws(() => read({ defaults: ['KEY={{KEY?}}'] }), /defaults\[0\] has a \{\{…\}\} placeholder/);
  assert.throws(() => read({ defaults: ['A={{ near }}'] }), /defaults\[0\] has a \{\{…\}\} placeholder/);
  assert.throws(() => read({ defaults: 'A=1' }), /envFiles\[0\]\.defaults must be a list/);
  assert.throws(() => read({ defaults: [''] }), /envFiles\[0\]\.defaults\[0\] must be a non-empty string/);
});

test('a database names its env files by key: an entry\'s secret, or the key its path makes', () => {
  const db = { engine: 'postgres', dir: '.', migrate: null, seed: null, paths: [], migrations: null, user: null, name: null };
  const envFiles = [{ path: 'api/.env', secret: 'api-env', overrides: [] }, { path: 'web/.env.local', overrides: [] }];
  const project = parseProject({ ...EMPTY_PROJECT, envFiles, databases: [{ ...db, envFiles: ['api-env', 'web-env-local'] }] });
  assert.deepEqual(project.databases[0].envFiles, ['api-env', 'web-env-local']);
  assert.throws(() => parseProject({ ...EMPTY_PROJECT, envFiles, databases: [{ ...db, envFiles: ['web/.env.local'] }] }), /databases\[0\]\.envFiles\[0\] must be lowercase/);
  assert.throws(() => parseProject({ ...EMPTY_PROJECT, envFiles, databases: [{ ...db, envFiles: ['web-env'] }] }),
    /databases\[0\]\.envFiles names web-env, which no envFiles entry has as its key \(its secret, or with none the key its path makes\)/);
});

test('a wrong project file names the field', () => {
  const full = (overrides) => parseProject({ ...EMPTY_PROJECT, ...overrides });
  const db = { engine: 'postgres', dir: '.', migrate: null, seed: null, envFiles: [], paths: [], migrations: null, user: null, name: null };
  assert.throws(() => parseProject([]), /the file must be a mapping of version, dependencies/);
  assert.throws(() => parseProject({ ...EMPTY_PROJECT, version: 3 }), /version must be 1, the format this version of Woodshed reads \(it is 3\)/);
  assert.throws(() => full({ dependencies: ['api'] }), /dependencies must be a mapping of installs/);
  assert.throws(() => full({ envFiles: [{ path: '../x', secret: null, overrides: [] }] }), /envFiles\[0\]\.path must be a path inside the repo/);
  assert.throws(() => full({ envFiles: [{ path: 'x', secret: 'Api_Env', overrides: [] }] }), /envFiles\[0\]\.secret must be lowercase/);
  assert.throws(() => full({ envFiles: [{ secret: null }] }), /envFiles\[0\] is missing path/);
  assert.throws(() => full({ app: fixtureApp({ frontendPort: 'web' }) }), /app\.frontendPort must be a port number/);
  assert.throws(() => full({ env: { PORT: 9000 } }), /env\.PORT must be a string: quote it/);
  assert.throws(() => full({ databases: [{ ...db, envFiles: ['api-env'] }] }), /databases\[0\]\.envFiles names api-env, which no envFiles entry has/);
  assert.throws(() => full({ databases: [{ ...db, engine: 'mysql' }] }), /databases\[0\]\.engine must be one of postgres, mongo \(it is "mysql"\)/);
  const { engine, ...noEngine } = db;
  assert.throws(() => full({ databases: [noEngine] }), /databases\[0\] is missing engine/);
  assert.throws(() => full({ databases: [db, { ...db, dir: 'other' }] }), /databases has postgres more than once: one database an engine/);
  assert.throws(() => full({ database: db }), /has database, which is not a field/, 'the one-database section from before the engines');
  assert.throws(() => full({ databases: db }), /databases must be a list/);
  assert.throws(() => exportLines({ project: full({ env: { 'A-B': 'x' } }), env: {} }), /env\.A-B is not a variable name/);
});

test('a postgres database names its migrations table, as its tool keeps it, and nothing is assumed without one', () => {
  const full = (overrides) => parseProject({ ...EMPTY_PROJECT, ...overrides });
  const db = { engine: 'postgres', dir: '.', migrate: null, seed: null, envFiles: [], paths: [], migrations: null, user: null, name: null };
  assert.equal(full({ databases: [db] }).databases[0].migrationsTable, null, 'left out is none, not some tool\'s table');
  const prisma = { table: '_prisma_migrations', column: 'migration_name' };
  assert.deepEqual(full({ databases: [{ ...db, migrationsTable: prisma }] }).databases[0].migrationsTable, prisma);
  assert.deepEqual(full({ databases: [{ ...db, migrationsTable: { table: 'app.schema_versions', column: 'version' } }] }).databases[0].migrationsTable,
    { table: 'app.schema_versions', column: 'version' });
  const bad = (migrationsTable) => () => full({ databases: [{ ...db, migrationsTable }] });
  assert.throws(bad({ table: 'x; DROP TABLE y', column: 'name' }), /databases\[0\]\.migrationsTable\.table must be a lowercase name, or schema\.name/);
  assert.throws(bad({ table: 'app.SchemaVersions', column: 'name' }), /migrationsTable\.table must be a lowercase name/, 'Postgres would fold it');
  assert.throws(bad({ table: 'a.b.c', column: 'name' }), /migrationsTable\.table must be a lowercase name, or schema\.name/);
  assert.throws(bad({ table: 'm', column: 'na me' }), /migrationsTable\.column must be a lowercase name$/);
  assert.throws(bad({ table: 'm' }), /migrationsTable is missing column/);
  assert.throws(bad('knex_migrations'), /migrationsTable must be a mapping of table, column/);
  assert.throws(() => full({ databases: [{ ...db, engine: 'mongo', migrationsTable: prisma }] }), /databases\[0\]\.migrationsTable is for a postgres database only/);
});

test('what a dump leaves out is the project\'s to say, and nothing without it', () => {
  const full = (overrides) => parseProject({ ...EMPTY_PROJECT, ...overrides });
  const db = { engine: 'postgres', dir: '.', migrate: null, seed: null, envFiles: [], paths: [], migrations: null, user: null, name: null };
  const mongo = { ...db, engine: 'mongo' };
  assert.deepEqual(full({ databases: [db] }).databases[0].dump, { skip: [], extensions: [] }, 'left out: every row, and no extension named');
  assert.deepEqual(full({ databases: [{ ...db, dump: { skip: ['audit_log', 'app.events'], extensions: ['postgis'] } }] }).databases[0].dump,
    { skip: ['audit_log', 'app.events'], extensions: ['postgis'] });
  assert.deepEqual(full({ databases: [{ ...mongo, dump: { skip: ['sessions.cache'] } }] }).databases[0].dump, { skip: ['sessions.cache'], extensions: [] });
  const bad = (database) => () => full({ databases: [database] });
  assert.throws(bad({ ...db, dump: { skip: ["x' --file=/etc/passwd"] } }), /databases\[0\]\.dump\.skip\[0\] must be a lowercase name, or schema\.name/);
  assert.throws(bad({ ...db, dump: { extensions: ['a.b'] } }), /dump\.extensions\[0\] must be a lowercase name$/);
  assert.throws(bad({ ...mongo, dump: { skip: ['a b'] } }), /dump\.skip\[0\] must be a collection's name/);
  assert.throws(bad({ ...mongo, dump: { extensions: ['pg_trgm'] } }), /dump\.extensions is for a postgres database only/);
  assert.throws(bad({ ...db, dump: { skips: [] } }), /dump has skips, which is not a field/);
});

// A field that can be none may be left out, and is none. What the field needs to work must be written, and a misspelt
// name is refused, so a typo is never read as "none".
test('only version must be written: a field left out is none, and a misspelt one still stops the read', () => {
  assert.deepEqual(parseProject({ version: 1 }), EMPTY_PROJECT, 'a file with only its version is a repo with nothing');
  const { app, ...noApp } = EMPTY_PROJECT;
  assert.equal(parseProject(noApp).app, null);
  assert.deepEqual(parseProject({ version: 1, envFiles: [{ path: 'api/.env' }] }).envFiles, [{ path: 'api/.env', secret: null, key: 'api-env', defaults: [], overrides: [] }]);
  const { stop, logs, paths, ...lean } = fixtureApp();
  assert.deepEqual(parseProject({ version: 1, app: lean }).app, { ...lean, stop: null, logs: {}, paths: [] });
  const [db] = parseProject({ version: 1, databases: [{ engine: 'mongo', dir: '.' }] }).databases;
  assert.deepEqual([db.migrate, db.seed, db.envFiles, db.paths, db.migrations, db.user, db.name], [null, null, [], [], null, null, null]);
  assert.throws(() => parseProject({ version: 2 }), /version must be 1/, 'the version still is');
  const { version, ...noVersion } = EMPTY_PROJECT;
  assert.throws(() => parseProject(noVersion), /is missing version/);
  assert.throws(() => parseProject({ ...EMPTY_PROJECT, envfiles: [] }), /has envfiles, which is not a field \(expected version, dependencies, env, envFiles/);
  const { howToProve, ...noAdvice } = fixtureApp();
  assert.throws(() => parseProject({ ...EMPTY_PROJECT, app: noAdvice }), /app is missing howToProve/);
  assert.throws(() => parseProject({ ...EMPTY_PROJECT, app: { ...fixtureApp(), stopp: 'x' } }), /app has stopp, which is not a field/);
  assert.throws(() => parseProject({ ...EMPTY_PROJECT, app: {} }), /app is missing start, frontendPort, backendPort, howToProve$/);
  assert.deepEqual(parseProject({ ...EMPTY_PROJECT, app: null }).app, null, 'null still says it has none');
});

test('apps: several named apps, the first the default and `app` to every reader of one', () => {
  const web = { name: 'web', label: 'Web app', ...fixtureApp({ frontendPort: 3001, paths: ['web/'] }) };
  const admin = { name: 'admin', ...fixtureApp({ frontendPort: 3000, paths: ['admin/'] }) };
  const project = parseProject({ version: 1, apps: [web, admin] });
  assert.deepEqual(project.apps.map((a) => [a.name, a.label, a.frontendPort, a.paths]), [['web', 'Web app', 3001, ['web/']], ['admin', 'admin', 3000, ['admin/']]],
    'a label left out is the name');
  assert.equal(project.app, project.apps[0], 'the default is what a reader of `app` gets');
  assert.equal(appNamed(project, 'admin').frontendPort, 3000);
  assert.equal(appNamed(project, undefined).name, 'web', 'no name is the default');
  assert.equal(appNamed(project, 'mobile'), null);
  assert.equal(appNamed(EMPTY_PROJECT, undefined), null);
});

test('one app is a project of one app, named app, and none is no apps', () => {
  const project = parseProject({ version: 1, app: fixtureApp() });
  assert.deepEqual(project.app, fixtureApp(), 'app reads as it always did');
  assert.deepEqual(project.apps, [{ name: 'app', label: 'app', ...fixtureApp() }]);
  assert.equal(appNamed(project, null), project.apps[0]);
  assert.deepEqual(parseProject({ version: 1 }).apps, []);
  assert.deepEqual(parseProject({ version: 1, app: null, apps: [] }).apps, [], 'both written as none is none');
});

test('apps refuses app beside it, a repeated or bad name, bad ports and a misspelt field', () => {
  const full = (overrides) => () => parseProject({ ...EMPTY_PROJECT, ...overrides });
  const named = (name, overrides = {}) => ({ name, ...fixtureApp(overrides) });
  assert.throws(full({ app: fixtureApp(), apps: [named('web')] }), /has both app and apps: write app for one app, or apps for several/);
  assert.throws(full({ apps: [named('web'), named('admin'), named('web')] }), /apps has web more than once/);
  assert.throws(full({ apps: [named('Web')] }), /apps\[0\]\.name must be lowercase letters, digits and dashes/);
  assert.throws(full({ apps: [fixtureApp()] }), /apps\[0\] is missing name/);
  assert.throws(full({ apps: [named('web'), named('admin', { frontendPort: 70000 })] }), /apps\[1\]\.frontendPort must be a port number/);
  assert.throws(full({ apps: [named('web', { backendPort: 'api' })] }), /apps\[0\]\.backendPort must be a port number/);
  assert.throws(full({ apps: [{ ...named('web'), lable: 'Web' }] }), /apps\[0\] has lable, which is not a field/);
  assert.throws(full({ apps: [{ ...named('web'), label: '' }] }), /apps\[0\]\.label must be a non-empty string/);
  assert.throws(full({ apps: { web: fixtureApp() } }), /apps must be a list of apps/);
  const { howToProve, ...noAdvice } = fixtureApp();
  assert.throws(full({ apps: [{ name: 'web', ...noAdvice }] }), /apps\[0\] is missing howToProve/);
});

const API_INSTALL = { dir: 'api', files: ['deps.lock'], command: 'make deps', output: ['vendor', '~/.cache/tool'] };

test('dependencies are the installs the image runs, in the repo\'s own words, and name no variable', () => {
  const dependencies = { installs: [API_INSTALL, { ...API_INSTALL, dir: '.', files: ['a.lock', 'pkgs/*/manifest'] }] };
  assert.deepEqual(parseProject({ ...EMPTY_PROJECT, dependencies }).dependencies, dependencies);
  assert.deepEqual(parseProject(EMPTY_PROJECT).dependencies, { installs: [] }, 'none: nothing to install');
  const wrong = (d) => () => parseProject({ ...EMPTY_PROJECT, dependencies: { installs: [], ...d } });
  const one = (i) => wrong({ installs: [{ ...API_INSTALL, ...i }] });
  assert.throws(wrong({ tokenVariable: 'REGISTRY_TOKEN' }), /dependencies has tokenVariable, which is not a field/);
  assert.throws(one({ dir: '../x' }), /installs\[0\]\.dir must be a path inside the repo/);
  assert.throws(one({ files: [] }), /installs\[0\]\.files must name at least one file/);
  assert.throws(one({ files: ['../deps.lock'] }), /installs\[0\]\.files\[0\] must be a path inside the repo/);
  assert.throws(one({ files: ['my deps.lock'] }), /installs\[0\]\.files\[0\] must have no spaces/);
  assert.throws(one({ command: 'make\ndeps' }), /installs\[0\]\.command must be one line/);
  assert.throws(one({ output: ['/opt/x'] }), /installs\[0\]\.output\[0\] must be a path under the install's dir, or ~\/ for the home/);
  assert.throws(one({ output: ['~/'] }), /not the home itself/);
  assert.throws(one({ output: 'vendor' }), /installs\[0\]\.output must be a list/);
  assert.throws(one({ output: [] }), /installs\[0\]\.output must name at least one folder/);
  assert.throws(one({ output: ['dist*'] }), /installs\[0\]\.output\[0\] must be a path, not a glob/);
  assert.deepEqual(parseProject({ ...EMPTY_PROJECT, dependencies: {} }).dependencies, { installs: [] }, 'installs left out: none');
  const { output, ...noOutput } = API_INSTALL;
  assert.throws(wrong({ installs: [{ ...noOutput, outputs: output }] }), /installs\[0\] is missing output; and has outputs, which is not a field/);
  assert.throws(wrong({ installs: [API_INSTALL, API_INSTALL] }), /has api more than once/);
});

test('the installs\' manifest is one tab-separated line each, for session/deps.sh', () => {
  assert.equal(installsManifest({ installs: [] }), '');
  assert.equal(installsManifest({ installs: [{ ...API_INSTALL, files: ['a', 'b/*'], command: 'a && b' }] }),
    'install\tapi\ta b/*\tvendor ~/.cache/tool\ta && b\n');
});

const REVIEW = { author: 'ci[bot]', heading: '## Review', workflow: '.github/workflows/review.yml', rerun: '[review]', commentAuthor: null, runner: 'actions' };
const PULL_REQUESTS = {
  review: REVIEW,
  suites: [{ name: 'e2e suite', workflow: '.github/workflows/e2e.yml', jobs: 'e2e run', rerun: null }],
  qa: { check: 'QA', label: 'qa', heading: '## QA', author: 'ci[bot]', runner: 'actions', autoLabel: false, recordings: 'signed-in' },
  mergeRisk: { check: 'Merge risk' },
  autoMerge: { enabled: true, tiers: ['Low'], paths: ['docs/'] },
};

test('pullRequests names the repo\'s own review, suites, QA and Merge risk checks', () => {
  assert.deepEqual(parseProject({ ...EMPTY_PROJECT, pullRequests: PULL_REQUESTS }).pullRequests, PULL_REQUESTS);
  assert.equal(parseProject({ ...EMPTY_PROJECT, pullRequests: null }).pullRequests, null, 'null: no gates of the repo\'s');
  const none = { review: null, suites: [], qa: null, mergeRisk: null, autoMerge: null };
  assert.deepEqual(parseProject({ ...EMPTY_PROJECT, pullRequests: none }).pullRequests, none);
});

test('pullRequests.runsOn names the console that does the automatic work, and is left out when not set', () => {
  const parsed = (pullRequests) => parseProject({ ...EMPTY_PROJECT, pullRequests }).pullRequests;
  assert.equal(parsed({ ...PULL_REQUESTS, runsOn: 'acme-woodshed[bot]' }).runsOn, 'acme-woodshed[bot]');
  assert.equal(Object.hasOwn(parsed(PULL_REQUESTS), 'runsOn'), false);
  assert.throws(() => parsed({ ...PULL_REQUESTS, runsOn: 7 }), /pullRequests\.runsOn/);
  assert.equal(parsed({ ...PULL_REQUESTS, runsOn: 'acme-woodshed[bot]/acme-2' }).runsOn, 'acme-woodshed[bot]/acme-2', 'one of the App\'s consoles');
  for (const bad of ['joel', 'acme-woodshed[bot]/', 'acme-woodshed[bot]/Acme', 'acme-woodshed[bot]/a/b', 'acme-woodshed[bot] /acme']) {
    assert.throws(() => parsed({ ...PULL_REQUESTS, runsOn: bad }), /pullRequests\.runsOn must be a GitHub App's login/, bad);
  }
});

test('review.runner: defaults to actions and needs a workflow, woodshed may leave the workflow out', () => {
  const full = (pullRequests) => parseProject({ ...EMPTY_PROJECT, pullRequests });
  const { runner, ...noRunner } = REVIEW;
  assert.equal(full({ ...PULL_REQUESTS, review: noRunner }).pullRequests.review.runner, 'actions', 'left out runs in the workflow');
  const { workflow, ...noWorkflow } = noRunner;
  assert.throws(() => full({ ...PULL_REQUESTS, review: noWorkflow }), /pullRequests\.review is missing workflow/);
  const wood = full({ ...PULL_REQUESTS, review: { ...noWorkflow, runner: 'woodshed' } }).pullRequests.review;
  assert.deepEqual([wood.runner, wood.workflow], ['woodshed', null], 'a review session needs no workflow');
  assert.throws(() => full({ ...PULL_REQUESTS, review: { ...REVIEW, runner: 'jenkins' } }), /pullRequests\.review\.runner must be one of actions, woodshed/);
});

test('autoMerge: tiers and paths default, enabled is required, and it needs review and mergeRisk', () => {
  const full = (pullRequests) => parseProject({ ...EMPTY_PROJECT, pullRequests });
  const { autoMerge, ...noAuto } = PULL_REQUESTS;
  assert.equal(full(noAuto).pullRequests.autoMerge, null, 'left out is none');
  assert.deepEqual(full({ ...PULL_REQUESTS, autoMerge: { enabled: false } }).pullRequests.autoMerge, { enabled: false, tiers: ['Low'], paths: [] }, 'tiers and paths default');
  assert.throws(() => full({ ...PULL_REQUESTS, autoMerge: { tiers: ['Low'] } }), /pullRequests\.autoMerge is missing enabled/);
  assert.throws(() => full({ ...PULL_REQUESTS, autoMerge: { enabled: true, tiers: ['Lowish'] } }), /tiers\[0\] must be one of Low, Medium, High/);
  assert.throws(() => full({ ...PULL_REQUESTS, review: null, mergeRisk: null, autoMerge: { enabled: true } }), /pullRequests\.autoMerge needs pullRequests\.review/);
  assert.throws(() => full({ ...PULL_REQUESTS, mergeRisk: null, autoMerge: { enabled: true } }), /pullRequests\.autoMerge needs pullRequests\.mergeRisk/);
});

test('review.rerunAliases: other tags that start the review, left out when empty, and only beside a rerun', () => {
  const review = (r) => parseProject({ ...EMPTY_PROJECT, pullRequests: { ...PULL_REQUESTS, review: r } }).pullRequests.review;
  assert.deepEqual(review({ ...REVIEW, rerunAliases: ['[ai]'] }).rerunAliases, ['[ai]']);
  assert.equal(Object.hasOwn(review({ ...REVIEW, rerunAliases: [] }), 'rerunAliases'), false);
  assert.throws(() => review({ ...REVIEW, rerunAliases: '[ai]' }), /pullRequests\.review\.rerunAliases must be a list/);
  assert.throws(() => review({ ...REVIEW, rerun: null, rerunAliases: ['[ai]'] }), /rerunAliases needs rerun/);
});

test('a wrong pullRequests section names the field', () => {
  const full = (pullRequests) => parseProject({ ...EMPTY_PROJECT, pullRequests });
  const { suites, ...noSuites } = PULL_REQUESTS;
  assert.deepEqual(full(noSuites).pullRequests.suites, [], 'left out is none');
  const { commentAuthor, rerun, ...lean } = REVIEW;
  assert.deepEqual(full({ ...PULL_REQUESTS, review: lean }).pullRequests.review, { ...lean, rerun: null, commentAuthor: null });
  const { heading, ...noHeading } = REVIEW;
  assert.throws(() => full({ ...PULL_REQUESTS, review: noHeading }), /pullRequests\.review is missing heading/);
  assert.throws(() => full({ ...PULL_REQUESTS, review: { ...REVIEW, workflow: '../x.yml' } }), /pullRequests\.review\.workflow must be a path inside the repo/);
  assert.throws(() => full({ ...PULL_REQUESTS, suites: [{ name: 'x' }] }), /pullRequests\.suites\[0\] is missing workflow, jobs$/);
  assert.throws(() => full({ ...PULL_REQUESTS, qa: { ...PULL_REQUESTS.qa, label: '' } }), /pullRequests\.qa\.label must be a non-empty string/);
  assert.throws(() => full({ ...PULL_REQUESTS, review: null }), /pullRequests\.mergeRisk needs pullRequests\.review/);
  const { runner, ...noRunner } = PULL_REQUESTS.qa;
  assert.equal(full({ ...PULL_REQUESTS, qa: noRunner }).pullRequests.qa.runner, 'actions', 'left out, QA runs in the repo\'s CI');
  assert.equal(full({ ...PULL_REQUESTS, qa: { ...noRunner, runner: 'woodshed' } }).pullRequests.qa.runner, 'woodshed');
  const { author, ...noAuthor } = PULL_REQUESTS.qa;
  assert.equal(full({ ...PULL_REQUESTS, qa: { ...noAuthor, runner: 'woodshed' } }).pullRequests.qa.author, null, 'a QA session has no comment author');
  assert.throws(() => full({ ...PULL_REQUESTS, qa: noAuthor }), /pullRequests\.qa is missing author/);
  const { author: _author, ...noReviewAuthor } = REVIEW;
  assert.equal(full({ ...PULL_REQUESTS, review: { ...noReviewAuthor, runner: 'woodshed' } }).pullRequests.review.author, null, 'a review session\'s author is the console\'s to fill in');
  assert.throws(() => full({ ...PULL_REQUESTS, review: noReviewAuthor }), /pullRequests\.review is missing author/);
  assert.throws(() => full({ ...PULL_REQUESTS, qa: { ...noAuthor, runner: 'woodshed', author: '' } }), /pullRequests\.qa\.author must be a non-empty string/);
  assert.throws(() => full({ ...PULL_REQUESTS, qa: { ...noRunner, runner: 'jenkins' } }), /pullRequests\.qa\.runner must be one of actions, woodshed/);
  assert.equal(full(PULL_REQUESTS).pullRequests.qa.autoLabel, false, 'left out, a person adds the label');
  assert.equal(full({ ...PULL_REQUESTS, qa: { ...noRunner, runner: 'woodshed', autoLabel: true } }).pullRequests.qa.autoLabel, true);
  assert.throws(() => full({ ...PULL_REQUESTS, qa: { ...PULL_REQUESTS.qa, autoLabel: 'yes' } }), /pullRequests\.qa\.autoLabel must be true or false/);
  assert.throws(() => full({ ...PULL_REQUESTS, qa: { ...noRunner, autoLabel: true } }), /autoLabel needs runner: woodshed and pullRequests\.review/);
  assert.throws(() => full({ ...PULL_REQUESTS, review: null, mergeRisk: null, qa: { ...noRunner, runner: 'woodshed', autoLabel: true } }), /autoLabel needs/);
  assert.equal(full({ ...PULL_REQUESTS, qa: noRunner }).pullRequests.qa.recordings, 'signed-in', 'left out, only whoever may open the session watches');
  assert.equal(full({ ...PULL_REQUESTS, qa: { ...noRunner, runner: 'woodshed', recordings: 'public' } }).pullRequests.qa.recordings, 'public');
  assert.throws(() => full({ ...PULL_REQUESTS, qa: { ...noRunner, runner: 'woodshed', recordings: true } }), /pullRequests\.qa\.recordings must be one of signed-in, public/);
  assert.throws(() => full({ ...PULL_REQUESTS, qa: { ...noRunner, recordings: 'public' } }), /pullRequests\.qa\.recordings needs runner: woodshed/);
});

test('editor is true or false, and off when left out, so a branch from before it still starts', () => {
  assert.equal(parseProject({ ...EMPTY_PROJECT, editor: true }).editor, true);
  assert.equal(parseProject({ ...EMPTY_PROJECT, editor: false }).editor, false);
  const { editor, ...without } = EMPTY_PROJECT;
  assert.equal(parseProject(without).editor, false);
  assert.equal(EMPTY_PROJECT.editor, false, 'a repo with no project file');
  assert.throws(() => parseProject({ ...EMPTY_PROJECT, editor: 'yes' }), /editor must be true or false/);
  assert.throws(() => parseProject({ ...EMPTY_PROJECT, editr: true }), /has editr, which is not a field/);
});

test('githubWorkflows is none or write, and none when left out', () => {
  assert.equal(parseProject({ ...EMPTY_PROJECT, githubWorkflows: 'write' }).githubWorkflows, 'write');
  assert.equal(parseProject({ ...EMPTY_PROJECT, githubWorkflows: 'none' }).githubWorkflows, 'none');
  const { githubWorkflows, ...without } = EMPTY_PROJECT;
  assert.equal(parseProject(without).githubWorkflows, 'none');
  assert.throws(() => parseProject({ ...EMPTY_PROJECT, githubWorkflows: 'read' }), /githubWorkflows must be one of none, write \(it is "read"\)/);
  assert.throws(() => parseProject({ ...EMPTY_PROJECT, githubWorkflows: true }), /githubWorkflows must be one of none, write/);
});

test('githubProjects is none or write, none when left out, and goes with githubWorkflows either way', () => {
  assert.equal(parseProject({ ...EMPTY_PROJECT, githubProjects: 'write' }).githubProjects, 'write');
  assert.equal(parseProject({ ...EMPTY_PROJECT, githubProjects: 'none' }).githubProjects, 'none');
  const { githubProjects, ...without } = EMPTY_PROJECT;
  assert.equal(parseProject(without).githubProjects, 'none');
  assert.equal(EMPTY_PROJECT.githubProjects, 'none', 'a repo with no project file');
  const both = parseProject({ ...EMPTY_PROJECT, githubWorkflows: 'write', githubProjects: 'write' });
  assert.deepEqual([both.githubWorkflows, both.githubProjects], ['write', 'write']);
  assert.throws(() => parseProject({ ...EMPTY_PROJECT, githubProjects: 'read' }), /githubProjects must be one of none, write \(it is "read"\)/);
  assert.throws(() => parseProject({ ...EMPTY_PROJECT, githubProjects: true }), /githubProjects must be one of none, write/);
});

test('githubAccess is full or repo, and full when left out', () => {
  assert.equal(parseProject({ ...EMPTY_PROJECT, githubAccess: 'repo' }).githubAccess, 'repo');
  assert.equal(parseProject({ ...EMPTY_PROJECT, githubAccess: 'full' }).githubAccess, 'full');
  const { githubAccess, ...without } = EMPTY_PROJECT;
  assert.equal(parseProject(without).githubAccess, 'full');
  assert.throws(() => parseProject({ ...EMPTY_PROJECT, githubAccess: 'scoped' }), /githubAccess must be one of full, repo \(it is "scoped"\)/);
  assert.throws(() => parseProject({ ...EMPTY_PROJECT, githubAccess: true }), /githubAccess must be one of full, repo/);
});

test('consoleLinks is true or false, and on when left out, so the console links as it did before the setting', () => {
  assert.equal(parseProject({ ...EMPTY_PROJECT, consoleLinks: false }).consoleLinks, false);
  assert.equal(parseProject({ ...EMPTY_PROJECT, consoleLinks: true }).consoleLinks, true);
  const { consoleLinks, ...without } = EMPTY_PROJECT;
  assert.equal(parseProject(without).consoleLinks, true);
  assert.equal(EMPTY_PROJECT.consoleLinks, true, 'a repo with no project file');
  assert.throws(() => parseProject({ ...EMPTY_PROJECT, consoleLinks: 'no' }), /consoleLinks must be true or false/);
});

test('pullRequests left out is none, and another version is named before its fields', () => {
  const { pullRequests, ...without } = EMPTY_PROJECT;
  assert.equal(parseProject(without).pullRequests, null);
  assert.throws(() => parseProject({ ...EMPTY_PROJECT, version: 3, reviewers: [] }), /version must be 1, .*\(it is 3\)/);
});

test('an empty project file, or one that is only comments, says what to write', (t) => {
  const dir = scratch(t);
  fs.mkdirSync(path.join(dir, '.woodshed'));
  fs.writeFileSync(path.join(dir, '.woodshed/project.yaml'), '# nothing yet\n');
  assert.throws(() => loadProject(dir), /\.woodshed\/project\.yaml: is empty: write version: 1 at least/);
});

test('a checkout without the file reads the default branch\'s, and a repo with neither is an empty project', (t) => {
  // What a session of this repo would have exported, whatever the session running the test has.
  const before = process.env.DEFAULT_BRANCH;
  t.after(() => {
    if (before === undefined) delete process.env.DEFAULT_BRANCH;
    else process.env.DEFAULT_BRANCH = before;
  });
  process.env.DEFAULT_BRANCH = 'main';
  const dir = scratch(t);
  const git = (...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'empty');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  assert.deepEqual(loadProject(dir), { ...EMPTY_PROJECT, from: 'none' });
  fs.mkdirSync(path.join(dir, '.woodshed'));
  fs.writeFileSync(path.join(dir, '.woodshed/project.yaml'), fixtureProject({ dependencies: { installs: [API_INSTALL] } }));
  git('add', '.');
  git('commit', '-q', '-m', 'project');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  git('checkout', '-q', '-b', 'old', 'HEAD');
  git('rm', '-q', '.woodshed/project.yaml');
  git('commit', '-q', '-m', 'a branch from before the file');
  const project = loadProject(dir);
  assert.deepEqual([project.from, project.dependencies.installs], ['default branch', [API_INSTALL]]);
});

// Only "the default branch has no such file" is an empty project: a git failure read that way would start a session
// with no env files, and only `from: none` in its log.
// A Woodshed session exports DEFAULT_BRANCH, so the test clears it first: without that it passes in CI and fails in
// every session.
test('a checkout without the file whose default branch cannot be read is an error, not an empty project', (t) => {
  const before = process.env.DEFAULT_BRANCH;
  t.after(() => {
    if (before === undefined) delete process.env.DEFAULT_BRANCH;
    else process.env.DEFAULT_BRANCH = before;
  });
  delete process.env.DEFAULT_BRANCH;
  const dir = scratch(t);
  execFileSync('git', ['-C', dir, 'init', '-q', '-b', 'trunk']);
  assert.throws(() => loadProject(dir), /\.woodshed\/project\.yaml: not in the checkout, and the repo's default branch could not be told/);
  const notARepo = scratch(t);
  assert.throws(() => loadProject(notARepo), /default branch could not be told/);
  process.env.DEFAULT_BRANCH = 'trunk';
  assert.throws(() => loadProject(dir), /the default branch's copy could not be read \(fatal: invalid object name 'origin\/trunk'/);
});

test('paths fill in the home and the checkout\'s folder name', () => {
  assert.equal(expandPath('~/.cache/servers/{{CHECKOUT}}/a.log', { repoDir: '/work/app', home: '/home/node' }), '/home/node/.cache/servers/app/a.log');
  assert.equal(expandPath('logs/a.log', { repoDir: '/work/x' }), '/work/x/logs/a.log');
});

test('the CLI writes the env files from the repo settings, never the old secrets\' variables, and prints the exports, fields and files', (t) => {
  const dir = scratch(t);
  fs.mkdirSync(path.join(dir, '.woodshed'));
  fs.writeFileSync(path.join(dir, '.woodshed/project.yaml'), fixtureProject({
    dependencies: { installs: [API_INSTALL] },
    env: { PORT: '8080', URL: 'http://localhost:{{PORT}}' },
    envFiles: [{ path: 'api/.env', secret: 'api-env', overrides: ['DB={{PGDATABASE}}'] }],
    rules: '.woodshed/rules.md',
  }));
  fs.writeFileSync(path.join(dir, '.woodshed/rules.md'), '- Run `make check`.\n');
  const cli = (args, env = {}) => execFileSync('node', [SCRIPT, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH, REPO_DIR: dir, ...env } });
  assert.equal(cli(['installs']), 'install\tapi\tdeps.lock\tvendor ~/.cache/tool\tmake deps\n');
  assert.equal(cli(['get', 'app.start']), '');
  assert.equal(cli(['env'], { PORT: '1' }), "export PORT='8080'\nexport URL='http://localhost:1'\n",
    'a value is filled in from the variables as they were, before any of these is set');
  assert.equal(cli(['secret-vars']), 'API_ENV\n');
  assert.equal(cli(['file', 'rules']), '- Run `make check`.\n');
  assert.equal(cli(['file', 'setup']), '');
  // The old Terraform secret's variable and own lines, which a task definition from before repo settings may still pass,
  // are not read.
  assert.equal(cli(['write-env-files'], { API_ENV: 'OLD=1', PGDATABASE: 'app', OWN_FILES: '{"api-env":"OLD=2"}' }), 'api/.env (base: 0 bytes)\n');
  assert.equal(fs.readFileSync(path.join(dir, 'api/.env'), 'utf8'), '\n\n# Woodshed overrides\nDB=app\n');
  const settings = path.join(dir, 'repo-settings.json');
  fs.writeFileSync(settings, JSON.stringify({
    project: 'app', envFiles: { 'api-env': { installation: 'SECRET=1', personal: 'MINE=1' } }, instructions: { installation: null, personal: null }, personalFor: 'octocat',
  }));
  assert.match(cli(['write-env-files'], { API_ENV: 'OLD=1', PGDATABASE: 'app', REPO_SETTINGS_FILE: settings }), /^api\/\.env \(layers: installation personal session, installation: 8 bytes, personal: 6 bytes, /);
  assert.equal(fs.readFileSync(path.join(dir, 'api/.env'), 'utf8'),
    'SECRET=1\n\n# Your own lines, from My settings\nMINE=1\n\n# Woodshed overrides\nDB=app\n');
});

test('the CLI writes an env file\'s defaults first, and counts them in what it prints', (t) => {
  const dir = scratch(t);
  fs.mkdirSync(path.join(dir, '.woodshed'));
  fs.writeFileSync(path.join(dir, '.woodshed/project.yaml'), fixtureProject({
    envFiles: [{ path: 'web/.env.local', defaults: ['FEATURE_PREVIEW=true'], overrides: ['DB={{PGDATABASE}}'] }],
  }));
  const cli = (env) => execFileSync('node', [SCRIPT, 'write-env-files'], { encoding: 'utf8', env: { PATH: process.env.PATH, REPO_DIR: dir, ...env } });
  assert.equal(cli({ PGDATABASE: 'app' }), 'web/.env.local (base: 0 bytes, defaults: 1)\n');
  assert.equal(fs.readFileSync(path.join(dir, 'web/.env.local'), 'utf8'),
    '# From the repo (.woodshed/project.yaml)\nFEATURE_PREVIEW=true\n\n# Woodshed overrides\nDB=app\n');
});

test('check prints what a session takes from the project file, and fails as a start would', (t) => {
  const dir = scratch(t);
  fs.mkdirSync(path.join(dir, '.woodshed'));
  const file = path.join(dir, '.woodshed/project.yaml');
  const cli = (args) => execFileSync('node', [SCRIPT, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: process.env.PATH, REPO_DIR: dir } });
  fs.writeFileSync(file, fixtureProject({
    dependencies: { installs: [API_INSTALL] },
    envFiles: [{ path: 'api/.env', secret: 'api-env', overrides: ['DB={{PGDATABASE}}'] }],
    app: fixtureApp(),
    rules: '.woodshed/rules.md',
  }));
  fs.writeFileSync(path.join(dir, '.woodshed/rules.md'), '- Run `make check`.\n');
  fs.mkdirSync(path.join(dir, 'api'));
  fs.writeFileSync(path.join(dir, 'api/deps.lock'), '');
  const out = cli(['check']);
  assert.match(out, /^\.woodshed\/project\.yaml: read from the checkout\n/);
  assert.match(out, /^installs: 1 \(api\)$/m);
  assert.match(out, /^env files: 1 \(api\/\.env from api-env\)$/m);
  assert.match(out, /^app: `.+`, frontend on \d+$/m);
  fs.rmSync(path.join(dir, '.woodshed/rules.md'));
  assert.throws(() => cli(['check']), (err) => /not in the checkout/.test(err.stderr), 'a rules file that is not there fails the check');
  fs.writeFileSync(file, 'version: 1\nenvfiles: []\n');
  assert.throws(() => cli(['check']), (err) => /envfiles/.test(err.stderr), 'a misspelt field fails the check');
});

test('checkoutDir is /work/<name>, the folder the session image clones into', () => {
  assert.equal(checkoutDir('acme/app'), '/work/app');
  assert.equal(checkoutDir('acme/web-app'), '/work/web-app');
  assert.throws(() => checkoutDir('web-app'), /not a repo/);
});

test('a project uses a variable when its env exports it, an env file writes it, or either takes it from the session', () => {
  const project = { ...EMPTY_PROJECT, env: { REDIS_URL: 'redis://127.0.0.1:6379', API: '{{PDF_URL}}' }, envFiles: [{ path: 'a/.env', secret: null, overrides: ['PGHOST={{PGHOST}}', 'KEY={{S3?}}'] }] };
  for (const name of ['REDIS_URL', 'PDF_URL', 'PGHOST', 'S3']) assert.equal(usesVariable(project, name), true, name);
  for (const name of ['MONGODB_URI', 'PGHOS', 'REDIS']) assert.equal(usesVariable(project, name), false, name);
  const withDefault = { ...EMPTY_PROJECT, envFiles: [{ path: 'a/.env', secret: null, defaults: ['REDIS_URL=redis://127.0.0.1:6379'], overrides: [] }] };
  assert.equal(usesVariable(withDefault, 'REDIS_URL'), true, 'a default the repo writes is the repo using it');
  assert.equal(usesVariable(EMPTY_PROJECT, 'REDIS_URL'), false);
});

test('a project needs the engine of each of its databases, whatever its env lines name', () => {
  const database = { engine: 'mongo', dir: 'api', migrate: null, seed: null, envFiles: [], paths: [], migrations: null, user: null, name: null };
  assert.deepEqual(neededDatabases(EMPTY_PROJECT), []);
  assert.deepEqual(neededDatabases({ ...EMPTY_PROJECT, databases: [database] }), ['mongo'], 'Mongo on its own');
  assert.deepEqual(neededDatabases({ ...EMPTY_PROJECT, databases: [{ ...database, engine: 'postgres' }, database] }), ['postgres', 'mongo']);
  assert.deepEqual(neededDatabases({ ...EMPTY_PROJECT, envFiles: [{ path: 'a/.env', secret: null, overrides: ['H={{PGHOST}}'] }] }), [],
    'a line naming an engine\'s variable is no database: it is left unset');
});

test('a repo with no project file of its own reads the installation\'s, matched in any case, from: installation', (t) => {
  const checkout = fixtureCheckout(scratch(t), { repo: 'acme/app' });
  const dir = fixtureProjectFiles(scratch(t), { 'Acme/APP': fixtureProject({ dependencies: { installs: [API_INSTALL] } }) });
  const project = loadProject(checkout, { projectFilesDir: dir });
  assert.deepEqual([project.from, project.dependencies.installs], ['installation', [API_INSTALL]]);
  assert.equal(installationProjectFile({ dir, repo: 'ACME/app' }).path, path.join(dir, 'Acme/APP.yaml'));
  assert.equal(loadProject(checkout, { projectFilesDir: dir, repo: 'other/app' }).from, 'none', 'another repo\'s file is not this one\'s');
});

test('the repo\'s own project file wins over the installation\'s, on its checkout or its default branch', (t) => {
  const checkout = fixtureCheckout(scratch(t), { repo: 'acme/app' });
  const dir = fixtureProjectFiles(scratch(t), { 'acme/app': fixtureProject({ editor: true }) });
  fs.mkdirSync(path.join(checkout, '.woodshed'));
  fs.writeFileSync(path.join(checkout, '.woodshed/project.yaml'), fixtureProject({ dependencies: { installs: [API_INSTALL] } }));
  const own = loadProject(checkout, { projectFilesDir: dir });
  assert.deepEqual([own.from, own.editor, own.dependencies.installs], ['checkout', false, [API_INSTALL]]);
  const git = (...args) => execFileSync('git', ['-C', checkout, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { stdio: 'ignore' });
  git('add', '.');
  git('commit', '-q', '-m', 'project');
  git('update-ref', `refs/remotes/origin/${process.env.DEFAULT_BRANCH || 'main'}`, 'HEAD');
  git('rm', '-q', '.woodshed/project.yaml');
  assert.deepEqual([loadProject(checkout, { projectFilesDir: dir }).from, loadProject(checkout, { projectFilesDir: dir }).editor], ['default branch', false]);
});

test('a repo\'s own file Woodshed cannot read gives way to the installation\'s, saying why; with none, the read stops', (t) => {
  const checkout = fixtureCheckout(scratch(t), { repo: 'acme/app' });
  const dir = fixtureProjectFiles(scratch(t), { 'acme/app': fixtureProject({ dependencies: { installs: [API_INSTALL] } }) });
  fs.mkdirSync(path.join(checkout, '.woodshed'), { recursive: true });
  fs.writeFileSync(path.join(checkout, '.woodshed/project.yaml'), 'version: 1\ndatabase: null\n');
  const project = loadProject(checkout, { projectFilesDir: dir });
  assert.equal(project.from, 'installation');
  assert.deepEqual(project.dependencies.installs, [API_INSTALL]);
  assert.match(project.repoFileError, /\.woodshed\/project\.yaml: has database, which is not a field/);
  assert.throws(() => loadProject(checkout), /\.woodshed\/project\.yaml: has database, which is not a field/);
  fs.writeFileSync(path.join(dir, 'acme/app.yaml'), 'version: 1\nenvfiles: []\n');
  assert.throws(() => loadProject(checkout, { projectFilesDir: dir }), /the installation's project file .*app\.yaml: has envfiles/);
});

test('a missing folder or file of the installation\'s is an empty project, as a repo with no file is', (t) => {
  const checkout = fixtureCheckout(scratch(t), { repo: 'acme/app' });
  const none = { ...EMPTY_PROJECT, from: 'none' };
  assert.deepEqual(loadProject(checkout, { projectFilesDir: path.join(scratch(t), 'missing') }), none);
  assert.deepEqual(loadProject(checkout, { projectFilesDir: fixtureProjectFiles(scratch(t), { 'acme/web': fixtureProject() }) }), none);
  assert.deepEqual(loadProject(checkout, { projectFilesDir: fixtureProjectFiles(scratch(t), { 'other/app': fixtureProject() }) }), none);
  assert.deepEqual(loadProject(checkout, { projectFilesDir: null }), none);
});

test('a malformed installation file stops the read as a malformed repo file does, naming the field and the file', (t) => {
  const checkout = fixtureCheckout(scratch(t), { repo: 'acme/app' });
  const dir = fixtureProjectFiles(scratch(t), { 'acme/app': 'version: 1\nenvfiles: []\n' });
  const file = path.join(dir, 'acme/app.yaml');
  assert.throws(() => loadProject(checkout, { projectFilesDir: dir }),
    { message: `the installation's project file ${file}: has envfiles, which is not a field (expected ${PROJECT_FIELDS[''].join(', ')})` });
  fs.writeFileSync(file, '# nothing yet\n');
  assert.throws(() => loadProject(checkout, { projectFilesDir: dir }), /the installation's project file .*app\.yaml: is empty: write version: 1 at least/);
  fs.writeFileSync(file, 'version: 2\n');
  assert.throws(() => loadProject(checkout, { projectFilesDir: dir }), /version must be 1/);
  const twice = fixtureProjectFiles(scratch(t), { 'acme/app': fixtureProject(), 'ACME/app': fixtureProject() });
  if (fs.readdirSync(twice).length === 2) assert.throws(() => loadProject(checkout, { projectFilesDir: twice }), /which name one repo: keep one/);
});

test('the installation\'s file needs the repo, told from the checkout\'s origin on GitHub', (t) => {
  const checkout = fixtureCheckout(scratch(t), { repo: 'acme/app.web' });
  assert.equal(repoOf(checkout), 'acme/app.web');
  for (const [url, repo] of [
    ['https://x-access-token:abc@github.com/Acme/App.git', 'Acme/App'], ['git@github.com:acme/app.git', 'acme/app'],
    ['ssh://git@github.com/acme/app', 'acme/app'], ['https://gitlab.com/acme/app.git', null], [`file://${checkout}`, null],
  ]) {
    execFileSync('git', ['-C', checkout, 'remote', 'set-url', 'origin', url]);
    assert.equal(repoOf(checkout), repo, url);
  }
  const dir = fixtureProjectFiles(scratch(t), { 'acme/app': fixtureProject() });
  assert.throws(() => loadProject(checkout, { projectFilesDir: dir }), /the repo could not be told from its origin/);
  assert.equal(repoOf(scratch(t)), null, 'not a checkout');
});

test('the CLI reads the installation\'s file from WOODSHED_PROJECT_FILES_DIR, and says so in `from`', (t) => {
  const checkout = fixtureCheckout(scratch(t), { repo: 'acme/app' });
  const dir = fixtureProjectFiles(scratch(t), { 'acme/app': fixtureProject({ dependencies: { installs: [API_INSTALL] } }) });
  const cli = (args, env = {}) => execFileSync('node', [SCRIPT, ...args], {
    encoding: 'utf8', env: { PATH: process.env.PATH, REPO_DIR: checkout, DEFAULT_BRANCH: process.env.DEFAULT_BRANCH || 'main', ...env },
  });
  assert.equal(cli(['get', 'from'], { WOODSHED_PROJECT_FILES_DIR: dir }), 'installation\n');
  assert.equal(cli(['installs'], { WOODSHED_PROJECT_FILES_DIR: dir }), 'install\tapi\tdeps.lock\tvendor ~/.cache/tool\tmake deps\n');
  assert.equal(cli(['get', 'from']), 'none\n');
  assert.equal(cli(['get', 'from'], { WOODSHED_PROJECT_FILES_DIR: '' }), 'none\n');
});

// The image runs as uid 1000, which need not own the installation's files.
test('an installation file this user cannot read says so, naming it, rather than reading as none', (t) => {
  if (process.getuid?.() === 0) return t.skip('root reads any file');
  const checkout = fixtureCheckout(scratch(t), { repo: 'acme/app' });
  const dir = fixtureProjectFiles(scratch(t), { 'acme/app': fixtureProject() });
  fs.chmodSync(path.join(dir, 'acme/app.yaml'), 0o000);
  assert.throws(() => loadProject(checkout, { projectFilesDir: dir }), /^Error: the installation's project file .*acme\/app\.yaml cannot be read by uid \d+: make it readable by everyone$/);
});

function staticImports(file) {
  const source = fs.readFileSync(file, 'utf8');
  const specifiers = [...source.matchAll(/^\s*(?:import|export)\b(?:[^'";]*?\bfrom)?\s*['"](\.{1,2}\/[^'"]+)['"]/gm)].map((m) => m[1]);
  return specifiers.map((s) => path.resolve(path.dirname(file), s));
}

function staticallyReaches(from, to, seen = new Set()) {
  if (from === to) return true;
  if (seen.has(from)) return false;
  seen.add(from);
  return staticImports(from).some((next) => staticallyReaches(next, to, seen));
}

test('project.mjs never statically imports projectCheck.mjs, which imports it: check loads it lazily', () => {
  const check = path.join(import.meta.dirname, 'projectCheck.mjs');
  assert.ok(staticallyReaches(check, SCRIPT), 'the walk reads projectCheck.mjs\'s import of project.mjs');
  assert.equal(staticallyReaches(SCRIPT, check), false, 'project.mjs reaches projectCheck.mjs through its static imports');
});

test('project.mjs never statically imports databases/index.mjs, which imports it: the engine names are in engines.mjs', () => {
  const databases = path.join(import.meta.dirname, 'databases', 'index.mjs');
  assert.ok(staticallyReaches(databases, SCRIPT), 'the walk reads databases/index.mjs\'s import of project.mjs');
  assert.equal(staticallyReaches(SCRIPT, databases), false, 'project.mjs reaches databases/index.mjs through its static imports');
});

test('repoFileReason gives the repo\'s own file\'s reason in one line, and never reads the installation\'s', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'project-reason-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'repo'));
  const repo = fixtureCheckout(path.join(dir, 'repo'), { repo: 'acme/app' });
  assert.equal(repoFileReason(repo), null, 'no file of its own');
  fs.mkdirSync(path.join(repo, '.woodshed'));
  fs.writeFileSync(path.join(repo, '.woodshed/project.yaml'), fixtureProject());
  assert.equal(repoFileReason(repo), null, 'a file that reads');
  fs.writeFileSync(path.join(repo, '.woodshed/project.yaml'), `version: 1\n${'x'.repeat(400)}: true\n`);
  const reason = repoFileReason(repo);
  assert.match(reason, /^\.woodshed\/project\.yaml: has x+/);
  assert.ok(reason.length <= 300 && !reason.includes('\n'), 'one line, cut at 300');
  // The installation's folder is never read for the reason (session/entrypoint.test.mjs runs it, with the command line).
  process.env.WOODSHED_PROJECT_FILES_DIR = fixtureProjectFiles(path.join(dir, 'files'), { 'acme/app': 'not: [yaml\n', 'acme/App': 'x' });
  t.after(() => { delete process.env.WOODSHED_PROJECT_FILES_DIR; });
  assert.equal(repoFileReason(repo), reason);
});

test('workflowSessions names each workflow once, with its events, prompt and caps', () => {
  const entry = { workflow: '.github/workflows/qa.yml', events: ['workflow_run'], prompt: '.woodshed/qa.md', maxUsd: 5 };
  const read = (workflowSessions) => parseProject({ version: 1, workflowSessions }).workflowSessions;
  assert.deepEqual(read([entry]), [{ ...entry, perDay: 5, whenRunning: 'refuse' }]);
  assert.deepEqual(parseProject({ version: 1 }).workflowSessions, []);
  for (const slack of ['engineering', '#eng-qa_2', 'C0123456789']) assert.equal(read([{ ...entry, slack }])[0].slack, slack);
  for (const slack of [null, '', 'Engineering team', 7]) assert.throws(() => read([{ ...entry, slack }]), /slack must be a Slack channel/);
  // Unquoted, a name with its # is a comment, which must not read as left out.
  const yaml = 'version: 1\nworkflowSessions:\n  - workflow: .github/workflows/qa.yml\n    events: [workflow_run]\n    prompt: q.md\n    maxUsd: 5\n    slack: #engineering\n';
  assert.throws(() => parseProject(parseYaml(yaml)), /slack/);
  assert.throws(() => read([entry, entry]), /more than once/);
  assert.throws(() => read([{ ...entry, workflow: 'qa.yml' }]), /must be a workflow file/);
  assert.throws(() => read([{ ...entry, events: [] }]), /events/);
  assert.throws(() => read([{ ...entry, events: ['pull_request'] }]), /cannot list pull_request/);
  assert.throws(() => read([{ ...entry, prompt: '../secret' }]), /inside the repo/);
  assert.throws(() => read([{ ...entry, maxUsd: 0 }]), /maxUsd/);
  assert.throws(() => read([{ ...entry, maxUsd: undefined }]), /maxUsd|missing/);
  assert.throws(() => read([{ ...entry, perDay: 1.5 }]), /perDay/);
  assert.throws(() => read([{ ...entry, whenRunning: 'queue' }]), /whenRunning/);
  // Issue sessions need no prompt or budget; an entry that has one of them has both.
  const tickets = { workflow: entry.workflow, events: entry.events, issues: true };
  assert.deepEqual(read([tickets]), [{ ...tickets, perDay: 5, whenRunning: 'refuse' }]);
  assert.deepEqual(read([{ ...entry, issues: true }])[0].prompt, entry.prompt);
  assert.equal(read([{ ...entry, issues: false }])[0].issues, undefined);
  assert.throws(() => read([{ ...tickets, issues: 'yes' }]), /true or false/);
  assert.throws(() => read([{ ...tickets, prompt: 'q.md' }]), /missing maxUsd/);
  assert.throws(() => read([{ ...tickets, maxUsd: 5 }]), /missing prompt/);
  assert.throws(() => read([{ ...tickets, slack: 'engineering' }]), /an entry with no prompt/);
  assert.throws(() => read([{ ...tickets, issues: false }]), /missing prompt/);
});
