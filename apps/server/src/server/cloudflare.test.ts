// Cloudflare Tunnel security invariants: token never written/logged, failed
// setup & existing DNS leave route.json untouched, minimal cloudflared env
// (PATH + HOME), and strict TunnelID / token validation.
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  cloudflareApi,
  fakeCloudflared,
  TOKEN,
  type StandInApi,
} from "../../tests/cloudflare-standin.ts";
import { cloudflare, cloudflareFolder, type Cloudflare } from "./cloudflare.ts";
import { RouteProblem } from "./remote-route.ts";

let home: string;
let stand: StandInApi;
let fake: Awaited<ReturnType<typeof fakeCloudflared>>;
let logged: string[];
let made: Cloudflare;

const open = (api = stand.api) =>
  cloudflare({
    home,
    api,
    places: [fake.binary],
    log: (e, f) => logged.push(JSON.stringify({ e, f })),
  });

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "rufi-cloudflare-"));
  stand = cloudflareApi(
    {
      "example.com": "zone-example",
      "home.example.com": "zone-home",
      "other.org": "zone-other",
    },
    { "zone-other": "acc1second" },
  );
  fake = await fakeCloudflared(join(home, "bin"));
  logged = [];
  made = open();
});
afterEach(() => made.route.close());

async function allFiles(dir = home): Promise<string[]> {
  const out: string[] = [];
  for (const name of await readdir(dir)) {
    const p = join(dir, name);
    out.push(
      ...((await lstat(p)).isDirectory()
        ? await allFiles(p)
        : [await readFile(p, "utf8")]),
    );
  }
  return out;
}

const routeFile = () => join(cloudflareFolder(home), "route.json");

describe("cloudflare tunnel", () => {
  it("uses only PATH+HOME for cloudflared, 0600 credentials, and keeps token out of files/logs/args/env", async () => {
    await made.setup(" Rufi.Home.Example.com ", `  ${TOKEN}\n`);
    const creds = join(
      cloudflareFolder(home),
      "tunnels",
      `${stand.tunnels[0]?.id ?? ""}.json`,
    );
    expect((await stat(creds)).mode & 0o777).toBe(0o600);

    expect(await made.route.up(41234, true)).toBe("rufi.home.example.com");
    const ran = await fake.ran();
    const own = new Set(["PWD", "SHLVL", "_", "__CF_USER_TEXT_ENCODING"]);
    expect(
      Object.keys(ran.env)
        .filter((k) => !own.has(k))
        .sort(),
    ).toEqual(["HOME", "PATH"]);
    expect(ran.env["HOME"]).toBe(cloudflareFolder(home));

    const leaked = [
      ...(await allFiles()),
      ...logged,
      ...ran.args,
      ...Object.values(ran.env),
    ].filter((s) => s.includes(TOKEN));
    expect(leaked).toEqual([]);
  });

  it("leaves route.json untouched on failed setup and never overwrites an existing DNS record", async () => {
    await made.setup("rufi.example.com", TOKEN);
    const before = await readFile(routeFile(), "utf8");

    stand.failNext("POST /zones/zone-other/dns_records");
    await expect(made.setup("rufi.other.org", TOKEN)).rejects.toThrow(
      RouteProblem,
    );
    expect(await readFile(routeFile(), "utf8")).toBe(before);

    stand.records.get("zone-example")?.push({
      id: "a1",
      type: "A",
      name: "blog.example.com",
      content: "192.0.2.10",
      proxied: false,
    });
    await expect(made.setup("blog.example.com", TOKEN)).rejects.toThrow(
      "already exists",
    );
    expect(
      stand.records
        .get("zone-example")
        ?.filter((r) => r.name === "blog.example.com"),
    ).toEqual([expect.objectContaining({ type: "A", content: "192.0.2.10" })]);
    expect(await readFile(routeFile(), "utf8")).toBe(before);
  });

  it("refuses empty/whitespace/control tokens and malformed TunnelID in API or saved files", async () => {
    for (const bad of ["", "   ", "bad token", "bad\r\nX: 1", "bad\x00token"]) {
      await expect(made.setup("rufi.example.com", bad)).rejects.toThrow(
        RouteProblem,
      );
    }
    expect(stand.asked).toEqual([]);

    const hostile = open((url, init) =>
      url.endsWith("/cfd_tunnel")
        ? Promise.resolve(
            new Response(
              JSON.stringify({
                success: true,
                errors: [],
                result: { id: "../bad\ningress:", name: "x" },
              }),
              { status: 200 },
            ),
          )
        : stand.api(url, init),
    );
    await expect(hostile.setup("rufi.example.com", TOKEN)).rejects.toThrow(
      RouteProblem,
    );
    expect(await made.state()).toMatchObject({ address: null });

    await mkdir(join(cloudflareFolder(home), "tunnels"), { recursive: true });
    await writeFile(
      join(cloudflareFolder(home), "tunnels", "bad.json"),
      JSON.stringify({
        AccountTag: "a",
        TunnelID: "../bad",
        TunnelName: "x",
        TunnelSecret: "s",
      }),
    );
    await writeFile(
      routeFile(),
      JSON.stringify({ tunnel: "../bad", address: "rufi.example.com" }),
    );
    expect(await made.state()).toMatchObject({ address: null });
    await expect(made.route.up(41234, true)).rejects.toThrow(
      new RouteProblem("Set up Cloudflare first."),
    );
  });
});
