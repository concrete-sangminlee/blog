import { bytesToBase64 } from "@/lib/encoding";

/**
 * Minimal GitHub client for the admin. Reads go through GraphQL, which
 * returns every post's UTF-8 text and blob SHA in ONE request (the old
 * admin made 1 + N REST calls and decoded them with `atob`, corrupting
 * Korean).
 *
 * Every save is ONE commit (GraphQL createCommitOnBranch): the post, its
 * new images, a renamed draft's old file, or a deleted post's images all
 * land together or not at all. Each blob SHA the editor loaded is checked
 * against the branch head first, as an optimistic-concurrency token.
 */

const API = "https://api.github.com";
/** Reads and status polls; writes carry images and get longer. */
const READ_TIMEOUT_MS = 20_000;
const WRITE_TIMEOUT_MS = 90_000;

export interface RepoRef {
  owner: string;
  name: string;
  branch: string;
}

export interface RemoteFile {
  path: string;
  name: string;
  sha: string;
  text: string;
}

export interface CommitResult {
  commitSha: string;
  commitUrl: string;
}

export interface FileAddition {
  path: string;
  bytes: Uint8Array;
}

/** A file the commit expects in a given state: its loaded blob SHA, or null for "must not exist". */
export interface ExpectedFile {
  path: string;
  sha: string | null;
}

export interface DeployRun {
  status: "queued" | "in_progress" | "completed" | "waiting" | "requested" | "pending";
  conclusion: "success" | "failure" | "cancelled" | "skipped" | "timed_out" | "action_required" | null;
  html_url: string;
}

export class GitHubError extends Error {
  override name = "GitHubError";
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }

  get isAuth(): boolean {
    return this.status === 401;
  }

  /** The file changed on GitHub since we loaded it. */
  get isConflict(): boolean {
    return this.status === 409 || this.status === 422;
  }

  /** No answer in time; the request may or may not have taken effect. */
  get isTimeout(): boolean {
    return this.status === 0;
  }
}

/** Git's blob id for these bytes: SHA-1 of "blob <length>\0" + bytes. */
export async function gitBlobSha(bytes: Uint8Array): Promise<string> {
  const header = new TextEncoder().encode(`blob ${bytes.byteLength}\0`);
  const data = new Uint8Array(header.byteLength + bytes.byteLength);
  data.set(header);
  data.set(bytes, header.byteLength);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-1", data));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

export class GitHubClient {
  readonly #token: string;
  readonly #repo: RepoRef;

  constructor(token: string, repo: RepoRef) {
    this.#token = token;
    this.#repo = repo;
  }

  async #request<T>(path: string, init: RequestInit = {}, timeout = READ_TIMEOUT_MS): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`${API}${path}`, {
        ...init,
        // A request that never answers would otherwise leave Save disabled
        // (and the editor locked) until the page is reloaded.
        signal: AbortSignal.timeout(timeout),
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${this.#token}`,
          "X-GitHub-Api-Version": "2022-11-28",
          ...(init.body ? { "Content-Type": "application/json" } : {}),
          ...init.headers,
        },
      });
    } catch (error) {
      if (error instanceof DOMException && error.name === "TimeoutError") {
        throw new GitHubError("GitHub가 응답하지 않습니다. 잠시 뒤 다시 시도해 주세요.", 0);
      }
      throw error;
    }
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      throw new GitHubError(describeError(response, body), response.status);
    }
    return body as T;
  }

  async #graphql<T>(query: string, variables: Record<string, unknown>, timeout = READ_TIMEOUT_MS): Promise<T> {
    const result = await this.#request<{ data?: T; errors?: { message: string; type?: string }[] }>(
      "/graphql",
      { method: "POST", body: JSON.stringify({ query, variables }) },
      timeout,
    );
    const first = result.errors?.[0];
    if (first) {
      const status = first.type === "NOT_FOUND" ? 404 : first.type === "FORBIDDEN" ? 403 : first.type === "STALE_DATA" ? 409 : 400;
      throw new GitHubError(status === 403 ? `권한이 없습니다: ${first.message}` : first.message, status);
    }
    if (!result.data) throw new GitHubError("GitHub 응답이 비어 있습니다", 500);
    return result.data;
  }

  /** Who the token belongs to and whether it may push to the repo. */
  async whoAmI(): Promise<{ login: string; canWrite: boolean }> {
    const data = await this.#graphql<{
      viewer: { login: string };
      repository: { viewerPermission: string | null } | null;
    }>(
      `query($owner: String!, $name: String!) {
        viewer { login }
        repository(owner: $owner, name: $name) { viewerPermission }
      }`,
      { owner: this.#repo.owner, name: this.#repo.name },
    );
    const permission = data.repository?.viewerPermission ?? "";
    return {
      login: data.viewer.login,
      canWrite: ["ADMIN", "MAINTAIN", "WRITE"].includes(permission),
    };
  }

  /** Every file directly inside `dir`, with text, in a single request. */
  async listFiles(dir: string): Promise<RemoteFile[]> {
    const data = await this.#graphql<{
      repository: {
        object: {
          entries?: {
            name: string;
            path: string;
            oid: string;
            type: string;
            object: { text: string | null; isTruncated: boolean } | null;
          }[];
        } | null;
      } | null;
    }>(
      `query($owner: String!, $name: String!, $expr: String!) {
        repository(owner: $owner, name: $name) {
          object(expression: $expr) {
            ... on Tree {
              entries {
                name path oid type
                object { ... on Blob { text isTruncated } }
              }
            }
          }
        }
      }`,
      { owner: this.#repo.owner, name: this.#repo.name, expr: `${this.#repo.branch}:${dir}` },
    );
    const entries = data.repository?.object?.entries ?? [];
    return entries
      .filter((entry) => entry.type === "blob" && entry.object?.text != null && !entry.object.isTruncated)
      .map((entry) => ({
        path: entry.path,
        name: entry.name,
        sha: entry.oid,
        text: entry.object?.text ?? "",
      }));
  }

  /** Which of these repository paths do not exist on the branch (one request). */
  async missingFiles(paths: readonly string[]): Promise<string[]> {
    if (paths.length === 0) return [];
    const vars = paths.map((_, i) => `$e${i}: String!`).join(", ");
    const fields = paths.map((_, i) => `f${i}: object(expression: $e${i}) { oid }`).join("\n");
    const variables: Record<string, unknown> = { owner: this.#repo.owner, name: this.#repo.name };
    paths.forEach((p, i) => (variables[`e${i}`] = `${this.#repo.branch}:${p}`));
    const data = await this.#graphql<{ repository: Record<string, { oid: string } | null> | null }>(
      `query($owner: String!, $name: String!, ${vars}) {
        repository(owner: $owner, name: $name) { ${fields} }
      }`,
      variables,
    );
    return paths.filter((_, i) => !data.repository?.[`f${i}`]);
  }

  /** One file's current text and SHA, or null when it does not exist. */
  async getFile(path: string): Promise<RemoteFile | null> {
    const data = await this.#graphql<{
      repository: { object: { oid: string; text: string | null } | null } | null;
    }>(
      `query($owner: String!, $name: String!, $expr: String!) {
        repository(owner: $owner, name: $name) {
          object(expression: $expr) { ... on Blob { oid text } }
        }
      }`,
      { owner: this.#repo.owner, name: this.#repo.name, expr: `${this.#repo.branch}:${path}` },
    );
    const object = data.repository?.object;
    if (!object || object.text == null) return null;
    return { path, name: path.split("/").pop() ?? path, sha: object.oid, text: object.text };
  }

  /** Every file path under `dir` (one level), e.g. a post's image folder. */
  async listPaths(dir: string): Promise<string[]> {
    const data = await this.#graphql<{
      repository: { object: { entries?: { path: string; type: string }[] } | null } | null;
    }>(
      `query($owner: String!, $name: String!, $expr: String!) {
        repository(owner: $owner, name: $name) {
          object(expression: $expr) { ... on Tree { entries { path type } } }
        }
      }`,
      { owner: this.#repo.owner, name: this.#repo.name, expr: `${this.#repo.branch}:${dir}` },
    );
    return (data.repository?.object?.entries ?? []).filter((e) => e.type === "blob").map((e) => e.path);
  }

  /**
   * Commit additions and deletions to the branch as ONE commit. `expect`
   * lists files whose current blob SHA must match what the editor loaded
   * (null: must not exist); otherwise nothing is written and a conflict is
   * thrown. If only the branch head moved (another file changed), the
   * check is redone against the new head, once.
   */
  async commit(
    message: string,
    changes: { additions: readonly FileAddition[]; deletions?: readonly string[] },
    expect: readonly ExpectedFile[],
  ): Promise<CommitResult> {
    for (let attempt = 0; ; attempt++) {
      const head = await this.#headAndBlobs(expect.map((e) => e.path));
      for (const [i, file] of expect.entries()) {
        const actual = head.blobs[i] ?? null;
        if (actual !== file.sha) {
          throw new GitHubError(
            file.sha === null
              ? `GitHub의 파일이 그사이 바뀌었거나 이미 존재합니다 (${file.path}이 이미 있습니다).`
              : `GitHub의 파일이 그사이 바뀌었거나 이미 존재합니다 (${file.path}).`,
            409,
          );
        }
      }
      try {
        const data = await this.#graphql<{ createCommitOnBranch: { commit: { oid: string; url: string } } }>(
          `mutation($input: CreateCommitOnBranchInput!) {
            createCommitOnBranch(input: $input) { commit { oid url } }
          }`,
          {
            input: {
              branch: { repositoryNameWithOwner: `${this.#repo.owner}/${this.#repo.name}`, branchName: this.#repo.branch },
              message: { headline: message },
              expectedHeadOid: head.oid,
              fileChanges: {
                additions: changes.additions.map((a) => ({ path: a.path, contents: bytesToBase64(a.bytes) })),
                deletions: (changes.deletions ?? []).map((path) => ({ path })),
              },
            },
          },
          WRITE_TIMEOUT_MS,
        );
        const commit = data.createCommitOnBranch.commit;
        return { commitSha: commit.oid, commitUrl: commit.url };
      } catch (error) {
        // The branch moved between the check and the commit: check again.
        const stale = error instanceof GitHubError && (error.status === 409 || /expected branch to point to|is at .* but expected/i.test(error.message));
        if (!stale || attempt >= 1) throw error;
      }
    }
  }

  async #headAndBlobs(paths: readonly string[]): Promise<{ oid: string; blobs: (string | null)[] }> {
    const vars = paths.map((_, i) => `, $e${i}: String!`).join("");
    const fields = paths.map((_, i) => `f${i}: object(expression: $e${i}) { oid }`).join("\n");
    const variables: Record<string, unknown> = {
      owner: this.#repo.owner,
      name: this.#repo.name,
      ref: `refs/heads/${this.#repo.branch}`,
    };
    paths.forEach((p, i) => (variables[`e${i}`] = `${this.#repo.branch}:${p}`));
    const data = await this.#graphql<{
      repository: ({ ref: { target: { oid: string } } | null } & Record<string, { oid: string } | null>) | null;
    }>(
      `query($owner: String!, $name: String!, $ref: String!${vars}) {
        repository(owner: $owner, name: $name) {
          ref(qualifiedName: $ref) { target { oid } }
          ${fields}
        }
      }`,
      variables,
    );
    const oid = data.repository?.ref?.target.oid;
    if (!oid) throw new GitHubError(`브랜치 ${this.#repo.branch}를 찾을 수 없습니다.`, 404);
    return { oid, blobs: paths.map((_, i) => (data.repository?.[`f${i}`] as { oid: string } | null)?.oid ?? null) };
  }

  /**
   * The Pages deploy run triggered by a commit, or null while GitHub hasn't
   * queued it yet. Needs the token's optional "Actions: read" permission;
   * without it GitHub answers 403 and the caller stops asking.
   */
  async getDeployRun(commitSha: string): Promise<DeployRun | null> {
    const data = await this.#request<{ workflow_runs: (DeployRun & { path: string })[] }>(
      `/repos/${this.#repo.owner}/${this.#repo.name}/actions/runs?head_sha=${encodeURIComponent(commitSha)}&event=push&per_page=10`,
    );
    const run = data.workflow_runs.find((r) => r.path.endsWith("/deploy.yml")) ?? null;
    return run && { status: run.status, conclusion: run.conclusion, html_url: run.html_url };
  }
}

function describeError(response: Response, body: unknown): string {
  const message =
    body && typeof body === "object" && "message" in body && typeof body.message === "string"
      ? body.message
      : `HTTP ${response.status}`;
  if (response.status === 401) return "토큰이 만료되었거나 올바르지 않습니다.";
  if (response.status === 403 || response.status === 429) {
    const remaining = response.headers.get("x-ratelimit-remaining");
    const reset = response.headers.get("x-ratelimit-reset");
    if (remaining === "0" && reset) {
      const at = new Date(Number(reset) * 1000).toLocaleTimeString("ko-KR");
      return `GitHub API 사용량 제한에 걸렸습니다. ${at} 이후 다시 시도하세요.`;
    }
    // Secondary (abuse) limits come with retry-after and say so; they are
    // not a permission problem.
    const retry = response.headers.get("retry-after");
    if (retry || /rate limit/i.test(message)) {
      return `GitHub API 사용량 제한에 걸렸습니다. ${retry ? `${retry}초 뒤` : "잠시 뒤"} 다시 시도하세요.`;
    }
    return `권한이 없습니다: ${message}`;
  }
  if (response.status === 409 || response.status === 422) {
    return `GitHub의 파일이 그사이 바뀌었거나 이미 존재합니다 (${message}).`;
  }
  return message;
}
