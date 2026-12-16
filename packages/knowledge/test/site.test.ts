import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createGuardedFetch } from "@botbot/agent";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseRobots, readSite, SiteError } from "../src/site.ts";

/** Site local de teste: home, sobre, preços, blog, uma página proibida no robots e armadilhas. */
const hits: string[] = [];
const otherHits: string[] = [];
let site: Server;
let other: Server;
let base = "";
let otherBase = "";

const html = (title: string, body: string) =>
  `<html><head><title>${title}</title></head><body>${body}</body></html>`;

function listen(server: Server): Promise<string> {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    });
  });
}

beforeAll(async () => {
  other = createServer((req, res) => {
    otherHits.push(req.url ?? "/");
    res.setHeader("content-type", "text/html");
    res.end(html("Outro", "<p>outro domínio</p>"));
  });
  otherBase = (await listen(other)).replace("127.0.0.1", "localhost");

  site = createServer((req, res) => {
    const path = req.url ?? "/";
    hits.push(path);
    res.setHeader("content-type", "text/html; charset=utf-8");
    switch (path) {
      case "/":
        res.end(
          html(
            "Pizzaria Boa",
            `<nav><a href="/blog/novidades">Blog</a> <a href="/sobre">Quem somos</a>
             <a href="/precos#topo">Cardápio e preços</a> <a href="/privado">Área</a>
             <a href="${otherBase}/fora">Parceiro</a> <a href="/logo.png">logo</a>
             <a href="mailto:oi@pizzaria.test">email</a></nav>
             <main><h1>Pizzaria Boa</h1><p>Pizzas artesanais no forno a lenha.</p></main>`,
          ),
        );
        return;
      case "/sobre":
        res.end(html("Sobre", "<h1>Sobre</h1><p>Desde 1998 no centro da cidade.</p>"));
        return;
      case "/precos":
        res.end(html("Preços", "<h1>Preços</h1><p>Pizza grande: R$ 60.</p>"));
        return;
      case "/blog/novidades":
        res.end(html("Blog", "<h1>Blog</h1><p>Novidades da casa.</p>"));
        return;
      case "/privado":
        res.end(html("Privado", "<p>não devia ser lido</p>"));
        return;
      case "/robots.txt":
        res.setHeader("content-type", "text/plain");
        res.end("User-agent: *\nDisallow: /privado\n");
        return;
      case "/grande":
        res.end(html("Grande", `<p>${"palavra ".repeat(2_000)}</p>`));
        return;
      case "/lento-home":
        res.end(html("Home lenta", '<p>Home.</p><a href="/sobre-lento">Sobre</a>'));
        return;
      case "/sobre-lento":
        return; // nunca responde
      case "/vai-metadados":
        res.statusCode = 302;
        res.setHeader("location", "http://169.254.169.254/latest/meta-data/");
        res.end();
        return;
      case "/vazio":
        res.end(html("", "<script>x()</script>"));
        return;
      default:
        res.statusCode = 404;
        res.end();
    }
  });
  base = await listen(site);
});

afterAll(async () => {
  site.closeAllConnections();
  other.closeAllConnections();
  await new Promise((r) => site.close(r));
  await new Promise((r) => other.close(r));
});

/** Estrito, com só o 127.0.0.1 liberado (como `CONNECTOR_TEST_ALLOW_ADDRESSES` em teste). */
const testFetch = createGuardedFetch({
  allowPrivate: false,
  testOnlyAllowAddresses: ["127.0.0.1"],
});
/** O de produção: nada local. */
const prodFetch = createGuardedFetch({ allowPrivate: false });

describe("readSite (P9-1)", () => {
  it("lê home, sobre e preços; não sai do domínio, respeita robots e pula arquivos", async () => {
    hits.length = 0;
    otherHits.length = 0;
    const r = await readSite(`${base}/`, { fetchImpl: testFetch, maxPages: 20 });
    const paths = r.paginas.map((p) => new URL(p.url).pathname);
    expect(paths.slice(0, 3)).toEqual(["/", "/sobre", "/precos"]);
    expect(paths).toContain("/blog/novidades");
    expect(paths).not.toContain("/privado");
    expect(hits).not.toContain("/privado");
    expect(hits).not.toContain("/logo.png");
    expect(otherHits).toEqual([]);
    expect(r.paginas[0]).toMatchObject({ titulo: "Pizzaria Boa" });
    expect(r.paginas[0]?.texto).toContain("forno a lenha");
    expect(r.paginas[2]?.texto).toContain("R$ 60");
    expect(r.truncado).toBe(false);
  });

  it("limite de páginas: para em maxPaginas e marca truncado", async () => {
    const r = await readSite(base, { fetchImpl: testFetch, maxPages: 2 });
    expect(r.paginas.map((p) => new URL(p.url).pathname)).toEqual(["/", "/sobre"]);
    expect(r.truncado).toBe(true);
  });

  it("limite de caracteres por página e no total", async () => {
    const one = await readSite(`${base}/grande`, { fetchImpl: testFetch, pageChars: 500 });
    expect(one.paginas[0]?.texto.length).toBeLessThanOrEqual(504);
    expect(one.paginas[0]?.texto.endsWith("[…]")).toBe(true);
    expect(one.truncado).toBe(true);

    const total = await readSite(base, { fetchImpl: testFetch, maxPages: 20, totalChars: 60 });
    const sum = total.paginas.reduce((n, p) => n + p.texto.replace(" […]", "").length, 0);
    expect(sum).toBeLessThanOrEqual(60);
    expect(total.truncado).toBe(true);
  });

  it("limite de tempo: devolve o que leu e marca truncado", async () => {
    const started = Date.now();
    const r = await readSite(`${base}/lento-home`, { fetchImpl: testFetch, timeoutMs: 400 });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(r.paginas.map((p) => new URL(p.url).pathname)).toEqual(["/lento-home"]);
    expect(r.truncado).toBe(true);
  });

  it("bloqueia IP privado, localhost e metadados (também por redirecionamento)", async () => {
    const code = async (url: string, f: typeof fetch) => {
      try {
        await readSite(url, { fetchImpl: f });
        return "ok";
      } catch (err) {
        return err instanceof SiteError ? err.code : String(err);
      }
    };
    expect(await code(base, prodFetch)).toBe("endereco_bloqueado");
    expect(await code("http://localhost:1/", prodFetch)).toBe("endereco_bloqueado");
    expect(await code("http://10.0.0.1/", prodFetch)).toBe("endereco_bloqueado");
    expect(await code("http://169.254.169.254/latest/meta-data/", prodFetch)).toBe(
      "endereco_bloqueado",
    );
    expect(await code(`${base}/vai-metadados`, testFetch)).toBe("endereco_bloqueado");
  });

  it("endereço inválido e site sem texto", async () => {
    await expect(readSite("ftp://exemplo.com", { fetchImpl: testFetch })).rejects.toMatchObject({
      code: "url_invalida",
    });
    await expect(
      readSite("http://user:senha@exemplo.com", { fetchImpl: testFetch }),
    ).rejects.toMatchObject({ code: "url_invalida" });
    await expect(readSite(`${base}/vazio`, { fetchImpl: testFetch })).rejects.toMatchObject({
      code: "sem_conteudo",
    });
    await expect(readSite(`${base}/nao-existe`, { fetchImpl: testFetch })).rejects.toMatchObject({
      code: "site_indisponivel",
    });
  });
});

describe("parseRobots", () => {
  it("grupo próprio vence o *, regra mais longa vence, Allow desempata", () => {
    const allowed = parseRobots(
      "User-agent: *\nDisallow: /\n\nUser-agent: BotbotCopiloto\nDisallow: /admin\nAllow: /admin/publico\nDisallow: /*.php$\n",
      "BotbotCopiloto",
    );
    expect(allowed("/")).toBe(true);
    expect(allowed("/admin/x")).toBe(false);
    expect(allowed("/admin/publico/a")).toBe(true);
    expect(allowed("/index.php")).toBe(false);
    expect(allowed("/index.php?x=1")).toBe(true);
    expect(parseRobots("User-agent: *\nDisallow: /\n", "X")("/qualquer")).toBe(false);
    expect(parseRobots("", "X")("/qualquer")).toBe(true);
  });
});
