import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

const ROOT = path.join(import.meta.dirname, "..", "..");
const temp = mkdtempSync(path.join(tmpdir(), "scripts-"));
after(() => rmSync(temp, { recursive: true, force: true }));

function run(command: string, args: string[], env: Record<string, string> = {}) {
  return new Promise<{ code: unknown; output: string }>((resolve) => {
    execFile(command, args, { cwd: ROOT, env: { ...process.env, ...env } }, (error, stdout, stderr) =>
      resolve({ code: error ? error.code : 0, output: stdout + stderr }),
    );
  });
}

describe("check:links", { concurrency: true }, () => {
  const server = createServer((request, response) => {
    // /<HEAD status>/<GET status>; "drop" closes the connection.
    const [, head, get] = (request.url ?? "").split("/");
    const answer = request.method === "HEAD" ? head : get;
    if (answer === "drop") request.socket.destroy();
    else response.writeHead(Number(answer)).end();
  });
  let origin = "";
  before(async () => {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(() => server.close());

  const checkLink = (link: string, nodeArgs: string[] = []) => {
    const dir = mkdtempSync(path.join(temp, "links-"));
    writeFileSync(path.join(dir, "post.md"), `---\ntitle: "제목"\n---\n\n[링크](${link})\n`);
    return run(process.execPath, [...nodeArgs, "scripts/check-external-links.mjs", `--dir=${dir}`]);
  };
  /** Make every request fail the way undici does. */
  const failWith = (code: string) => [
    "--import",
    `data:text/javascript,globalThis.fetch=async()=>{throw new TypeError("fetch failed",{cause:{code:"${code}"}})}`,
  ];

  it("asks GET whenever HEAD fails", async () => {
    for (const head of [400, 404, 405, 500, 501, "drop"]) {
      const { code, output } = await checkLink(`${origin}/${head}/200`);
      assert.match(output, /External links OK: 1\/1/, `HEAD ${head}`);
      assert.equal(code, 0);
    }
  });

  it("warns when a site refuses robots", async () => {
    for (const status of [401, 403, 429, 999]) {
      const { code, output } = await checkLink(`${origin}/${status}/${status}`);
      assert.match(output, new RegExp(`Unverifiable[^]*\\(${status}\\)`));
      assert.equal(code, 0);
    }
  });

  it("warns when the connection times out", async () => {
    // At once, because the script waits between its two attempts.
    await Promise.all(["UND_ERR_CONNECT_TIMEOUT", "ETIMEDOUT"].map(async (reason) => {
      const { code, output } = await checkLink("https://example.com/", failWith(reason));
      assert.match(output, /Unverifiable[^]*\(timeout\)/);
      assert.equal(code, 0);
    }));
  });

  it("still fails on links that are gone", async () => {
    const cases: [string, string, string[]?][] = [
      [`${origin}/404/404`, "404"],
      [`${origin}/410/410`, "410"],
      [`${origin}/500/500`, "HTTP 500"],
      ["https://example.com/", "ENOTFOUND", failWith("ENOTFOUND")],
    ];
    await Promise.all(cases.map(async ([link, detail, nodeArgs]) => {
      const { code, output } = await checkLink(link, nodeArgs);
      assert.match(output, new RegExp(`Broken external links:[^]*\\(${detail}\\)`));
      assert.equal(code, 1);
    }));
  });
});

describe("new-post", () => {
  const newPost = async (args: string[]) => {
    const dir = mkdtempSync(path.join(temp, "posts-"));
    const result = await run("npm", ["run", "new-post", ...args], { BLOG_CONTENT_DIR: dir });
    return { ...result, files: readdirSync(dir), dir };
  };

  it("uses --slug with or without npm's -- separator", async () => {
    for (const separator of [["--"], []]) {
      const { files, dir } = await newPost([...separator, "단순보 처짐 정리하기", "--slug=beam-deflection"]);
      assert.deepEqual(files, ["beam-deflection.mdx"]);
      assert.match(readFileSync(path.join(dir, "beam-deflection.mdx"), "utf8"), /^title: "?단순보 처짐 정리하기"?$/m);
    }
  });

  it("makes the address from the title without --slug", async () => {
    assert.deepEqual((await newPost(["단순보 처짐 정리하기"])).files, ["단순보-처짐-정리하기.mdx"]);
  });

  it("points at --slug when the title makes a long address", async () => {
    const { output, files } = await newPost(["단순보 처짐을 손계산과 코드로 비교하기"]);
    assert.equal(files.length, 1);
    assert.match(output, /--slug=영문-주소/);
  });

  it("shows a usage line that works, and creates nothing for a --slug without =", async () => {
    const usage = /사용법: npm run new-post -- "글 제목" \[--slug=영문-주소\]/;
    assert.match((await newPost([])).output, usage);
    for (const separator of [["--"], []]) {
      const { output, files } = await newPost([...separator, "단순보 처짐 정리하기", "--slug", "beam-deflection"]);
      assert.match(output, usage);
      assert.deepEqual(files, []);
    }
  });
});
