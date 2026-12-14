import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createGuardedFetch } from "@botbot/agent";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fetchPage, MAX_PAGE_BYTES, PageError } from "../src/fetch-page.ts";

let server: Server;
let base: string;
let bytesSent = 0;

beforeAll(async () => {
  server = createServer((req, res) => {
    const path = req.url ?? "/";
    if (path === "/ok") {
      res.setHeader("content-type", "text/html; charset=utf-8");
      res.end(
        "<html><head><title>Minha loja</title></head><body><nav>MENU</nav><h1>Entregas</h1><p>Entregamos em 10 dias.</p></body></html>",
      );
    } else if (path === "/texto") {
      res.setHeader("content-type", "text/plain");
      res.end("Só texto.");
    } else if (path === "/grande") {
      res.setHeader("content-type", "text/html");
      const chunk = Buffer.alloc(64 * 1024, "a");
      let n = 0;
      const timer = setInterval(() => {
        if (res.destroyed || n >= 96) {
          clearInterval(timer);
          return;
        }
        n++;
        bytesSent += chunk.length;
        res.write(chunk);
      }, 1);
      res.on("close", () => clearInterval(timer));
    } else if (path === "/zip") {
      res.setHeader("content-type", "application/zip");
      res.end("PK");
    } else if (path === "/404") {
      res.statusCode = 404;
      res.setHeader("content-type", "text/html");
      res.end("nada");
    } else if (path === "/redir") {
      res.statusCode = 302;
      res.setHeader("location", "/ok");
      res.end();
    } else if (path === "/redir-interno") {
      res.statusCode = 302;
      res.setHeader("location", "http://169.254.169.254/latest/meta-data");
      res.end();
    } else if (path === "/loop") {
      res.statusCode = 302;
      res.setHeader("location", "/loop");
      res.end();
    } else {
      res.statusCode = 500;
      res.end();
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});

// Servidor de teste fica em 127.0.0.1: estes testes usam o fetch comum (sem a trava).
const plain = fetch;

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return e instanceof PageError ? e.code : `outro: ${String(e)}`;
  }
  return "sem erro";
}

describe("fetchPage", () => {
  it("HTML vira título e seções, sem menu", async () => {
    const page = await fetchPage(`${base}/ok`, plain);
    expect(page.title).toBe("Minha loja");
    expect(page.sections.map((s) => s.text).join(" ")).toContain("Entregamos em 10 dias.");
    expect(page.sections.map((s) => s.text).join(" ")).not.toContain("MENU");
  });

  it("text/plain vira uma seção", async () => {
    const page = await fetchPage(`${base}/texto`, plain);
    expect(page.sections).toEqual([{ title: null, page: null, text: "Só texto." }]);
  });

  it("127.0.0.1 com o guard estrito é url_nao_permitida", async () => {
    const strict = createGuardedFetch({ allowPrivate: false });
    expect(await codeOf(fetchPage(`${base}/ok`, strict))).toBe("url_nao_permitida");
    expect(await codeOf(fetchPage("http://localhost:9/x", strict))).toBe("url_nao_permitida");
    expect(await codeOf(fetchPage("http://169.254.169.254/", strict))).toBe("url_nao_permitida");
  });

  it("esquemas que não são http(s) e URL inválida são url_nao_permitida", async () => {
    expect(await codeOf(fetchPage("file:///etc/passwd", plain))).toBe("url_nao_permitida");
    expect(await codeOf(fetchPage("ftp://x/y", plain))).toBe("url_nao_permitida");
    expect(await codeOf(fetchPage("não é url", plain))).toBe("url_nao_permitida");
  });

  it("página de 6 MB é pagina_grande_demais sem ler tudo", async () => {
    bytesSent = 0;
    expect(await codeOf(fetchPage(`${base}/grande`, plain))).toBe("pagina_grande_demais");
    expect(bytesSent).toBeLessThan(6 * 1024 * 1024);
    expect(MAX_PAGE_BYTES).toBe(5 * 1024 * 1024);
  });

  it("application/zip é tipo_nao_suportado; 404 é pagina_indisponivel", async () => {
    expect(await codeOf(fetchPage(`${base}/zip`, plain))).toBe("tipo_nao_suportado");
    expect(await codeOf(fetchPage(`${base}/404`, plain))).toBe("pagina_indisponivel");
  });

  it("segue redirecionamento comum; recusa o que vai para endereço interno e laços", async () => {
    expect((await fetchPage(`${base}/redir`, plain)).title).toBe("Minha loja");
    const strictOnlyInner: typeof fetch = (input, init) => {
      const url = String(input);
      return url.startsWith(base)
        ? plain(input, init)
        : createGuardedFetch({ allowPrivate: false })(input, init);
    };
    expect(await codeOf(fetchPage(`${base}/redir-interno`, strictOnlyInner))).toBe(
      "url_nao_permitida",
    );
    expect(await codeOf(fetchPage(`${base}/loop`, plain))).toBe("pagina_indisponivel");
  });
});
