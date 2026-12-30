// What the console reads from the repo's project file (.woodshed/project.yaml, docs/reference.md, "The project file"): its
// env files with their defaults and overrides for Repo settings (repoSettings.mjs), the gates a pull request waits for
// before it is posted (`pullRequests`, prAnnouncer.mjs), the avatar menu's workflow links (`workflowLinks`, server.mjs's
// /api/me), and the databases whose engines the installation must host before a session starts (`databases`), and where
// a database keeps its migrations, which Restore a dump counts a copy's against (`databases[].migrations`, with the table
// it records them in, what its dump commands leave out and its migrate command, dbRestore.mjs). Read from the repo's
// default branch, or the installation's file for a repo with none there or one whose own file does not parse
// (WOODSHED_PROJECT_FILES_DIR, shared/project.mjs), and kept for a while. A file that cannot be read leaves Repo settings
// showing the saved values alone, and holds the pull requests until it can be read: an unread file is not a file with no
// gates.
import { parseYaml } from '../shared/yamlLite.mjs';
import { parseProject } from '../shared/project.mjs';

const KEEP_MS = 10 * 60_000;
// A failed read is tried again sooner: the pull requests wait on it.
const RETRY_MS = 60_000;

/**
 * @param {{github: {projectFile: () => Promise<string|null>, fileNames: (folder: string) => Promise<string[]>},
 *          installationFile?: () => {text: string}|null, now?: () => number}} deps  `installationFile` is the
 *   installation's project file for the repo (installationProjectFile), read only when its default branch has none,
 *   or one that does not parse
 */
export function createProjectReader({ github, installationFile = () => null, now = Date.now }) {
  let pending = null;
  let readAt = -Infinity;
  let keepMs = KEEP_MS;
  let readFrom;

  // The repo's own file wins: the installation's is for a repo that has none, or one it cannot read (`parsed`). A
  // console with no repo yet has neither.
  async function readText() {
    if (github.repo === '') return { text: null, from: 'none' };
    const text = await github.projectFile();
    if (text !== null) return { text, from: 'default branch' };
    const supplied = installationFile();
    return supplied ? { text: supplied.text, from: 'installation' } : { text: null, from: 'none' };
  }

  // A default branch's file the console cannot read (one written for another version, say) gives way to the
  // installation's for the repo, where there is one, as a session's read does (loadProject): the console and the sessions
  // then run the repo from the same file. `repoFileError` says why the repo's was skipped.
  async function parsed() {
    const { text, from } = await readText();
    if (text === null) return { project: null, from };
    try {
      return { project: parseProject(parseYaml(text)), from };
    } catch (err) {
      const supplied = from === 'default branch' ? installationFile() : null;
      if (!supplied) throw err;
      const repoFileError = String(err?.message ?? err).split('\n')[0];
      return { project: parseProject(parseYaml(supplied.text)), from: 'installation', repoFileError };
    }
  }

  async function load() {
    try {
      const { project, from, repoFileError } = await parsed();
      console.log('projectFile: read', {
        found: project !== null, from, envFiles: project?.envFiles?.length ?? 0, pullRequests: Boolean(project?.pullRequests),
        databases: project?.databases?.map((d) => d.engine) ?? [], ...(repoFileError && { repoFileError }),
      });
      return { project, error: null, repoFileError: repoFileError ?? null };
    } catch (err) {
      console.warn('projectFile: not readable', { message: String(err?.message ?? err).split('\n')[0] });
      return { project: null, error: err };
    }
  }

  // One read at a time, shared: a second caller asking at once must wait for the first's answer, not see none.
  function read() {
    // The default project's client follows the console's default repo, which changes when the first one is added.
    if (!pending || now() - readAt >= keepMs || github.repo !== readFrom) {
      readFrom = github.repo;
      readAt = now();
      keepMs = KEEP_MS;
      pending = load().then((answer) => {
        if (answer.error) keepMs = RETRY_MS;
        return answer;
      });
    }
    return pending;
  }

  return {
    /**
     * @returns {Promise<object|null>}  the parsed `pullRequests`; null for a repo with none, or no project file
     * @throws {Error}  when the file could not be read or parsed
     */
    async pullRequests() {
      const { project, error } = await read();
      if (error) throw new Error(`the project file could not be read: ${String(error.message ?? error).split('\n')[0]}`);
      return project?.pullRequests ?? null;
    },
    /**
     * What Repo settings shows of the repo's own layer (repoSettings.mjs): each env file with its key, defaults and overrides,
     * the project's `env`, and its rules and setup files. None with no project file.
     * @returns {Promise<{envFiles: object[], env: Record<string, string>, rules: string|null, setup: string|null}>}
     * @throws {Error}  when the file could not be read or parsed
     */
    async repoLayer() {
      const { project, error } = await read();
      if (error) throw new Error(`the project file could not be read: ${String(error.message ?? error).split('\n')[0]}`);
      return { envFiles: project?.envFiles ?? [], env: project?.env ?? {}, rules: project?.rules ?? null, setup: project?.setup ?? null };
    },
    /**
     * @returns {Promise<boolean|null>}  whether what is posted to the repo may name the console's address (`consoleLinks`,
     *   true with no project file); null when the file could not be read
     */
    async consoleLinks() {
      const { project, error } = await read();
      if (error) return null;
      return project?.consoleLinks ?? true;
    },
    /**
     * @returns {Promise<{label: string, file: string}[]|null>}  the avatar menu's GitHub Actions links (`workflowLinks`),
     *   each by its file's name, which is how GitHub names a workflow's page; null when the file leaves the field out, there
     *   is no file, or it could not be read, which leaves the menu to the installation's WOODSHED_ACTIONS_WORKFLOWS
     */
    async workflowLinks() {
      const { project, error } = await read();
      if (error || !project?.workflowLinks) return null;
      return project.workflowLinks.map(({ label, workflow }) => ({ label, file: workflow.split('/').pop() }));
    },
    /**
     * @returns {Promise<object[]|null>}  the GitHub Actions workflows that may start a session (`workflowSessions`), []
     *   with no project file; null when the file could not be read, or the repo's own could not be parsed and the
     *   installation's was read in its place
     */
    async workflowSessions() {
      const { project, error, repoFileError } = await read();
      // As for workflows below: a workflow starts a session only where the repo said so.
      if (error || repoFileError) return null;
      return project?.workflowSessions ?? [];
    },
    /**
     * @returns {Promise<'full'|'repo'|null>}  how far a private session's GitHub token reaches (`githubAccess`, full with no
     *   project file); null when the file could not be read
     */
    async githubAccess() {
      const { project, error } = await read();
      if (error) return null;
      return project?.githubAccess ?? 'full';
    },
    /**
     * @returns {Promise<'none'|'write'|null>}  whether a coding session's GitHub token may change the repo's workflows
     *   (`githubWorkflows`, none with no project file); null when the file could not be read, or the repo's own could not
     *   be parsed and the installation's was read in its place
     */
    async githubWorkflows() {
      const { project, error, repoFileError } = await read();
      // A repo whose own file the console cannot read is read as unreadable here, not by the installation's file for
      // it: workflows are given only where the repo said so, or an installation's file speaks for a repo with none.
      if (error || repoFileError) return null;
      return project?.githubWorkflows ?? 'none';
    },
    /**
     * @returns {Promise<'none'|'write'|null>}  whether a coding session's GitHub token may edit the owner's GitHub Projects
     *   boards (`githubProjects`, none with no project file); null when the file could not be read, or the repo's own
     *   could not be parsed and the installation's was read in its place
     */
    async githubProjects() {
      const { project, error, repoFileError } = await read();
      // As for workflows: given only where the repo said so, or an installation's file speaks for a repo with none.
      if (error || repoFileError) return null;
      return project?.githubProjects ?? 'none';
    },
    /**
     * @returns {Promise<{engine: string, migrate: string|null, migrationsTable: object|null, dump: object}[]|null>}  the project's databases ([] with no project file); null when the file
     *   could not be read, which refuses nothing: the session checks its own copy at start
     */
    async databases() {
      const { project, error } = await read();
      if (error) return null;
      return project?.databases ?? [];
    },
    /**
     * @returns {Promise<string[]>}  the files in the engine's database's `migrations` folder on the default branch; []
     *   for a project with no such database, or one that keeps no migrations
     * @throws {Error}  when the file could not be read, or the folder not listed
     */
    async migrationFiles(engine) {
      const { project, error } = await read();
      if (error) throw new Error(`the project file could not be read: ${String(error.message ?? error).split('\n')[0]}`);
      const folder = project?.databases?.find((d) => d.engine === engine)?.migrations ?? null;
      if (!folder) {
        console.log('projectFile: no migrations folder', { engine });
        return [];
      }
      return github.fileNames(folder);
    },
  };
}
