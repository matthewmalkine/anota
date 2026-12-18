import { readFileSync } from "node:fs";
import { test, expect } from "@playwright/test";

test.use({ hasTouch: true });

test("drawing stays active after drawing and touching an existing box", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByLabel("E-mail", { exact: true }).fill("admin@anota.test");
  await page.getByLabel("Senha", { exact: true }).fill("browser-test-password");
  await page.getByRole("button", { name: /Entrar no workspace/ }).click();
  await expect(
    page.getByRole("heading", { name: "Projetos", exact: true }),
  ).toBeVisible();
  const cookies = await page.context().cookies();
  const headers = {
    "X-CSRF-Token": cookies.find((cookie) => cookie.name === "anota_csrf")!
      .value,
  };
  const project = await (
    await page.request.post("/api/v1/projects", {
      headers,
      data: { name: "Ferramenta de desenho" },
    })
  ).json();
  await page.request.post(`/api/v1/projects/${project.id}/labels`, {
    headers,
    data: { name: "componente" },
  });
  const image = await (
    await page.request.post(`/api/v1/projects/${project.id}/images`, {
      headers,
      multipart: {
        relative_path: "touch.png",
        file: {
          name: "touch.png",
          mimeType: "image/png",
          buffer: readFileSync(
            new URL("./fixtures/components.png", import.meta.url),
          ),
        },
      },
    })
  ).json();
  await page.goto(`/projects/${project.id}/annotate/${image.id}`);
  await expect(page.locator(".konvajs-content canvas")).toBeVisible();
  const drawTool = page.getByRole("button", {
    name: "Desenhar caixa · B",
    exact: true,
  });
  await expect(drawTool).toHaveClass(/active/);
  const bounds = (await page.locator(".konvajs-content").boundingBox())!;
  await page.mouse.move(
    bounds.x + bounds.width * 0.2,
    bounds.y + bounds.height * 0.35,
  );
  await page.mouse.down();
  await page.mouse.move(
    bounds.x + bounds.width * 0.45,
    bounds.y + bounds.height * 0.6,
    { steps: 10 },
  );
  await page.mouse.up();
  await expect(page.locator(".object-row")).toHaveCount(1);
  await expect(drawTool).toHaveClass(/active/);
  await page.locator(".object-main").first().click();
  await expect(drawTool).toHaveClass(/active/);
  await page.touchscreen.tap(
    bounds.x + bounds.width * 0.3,
    bounds.y + bounds.height * 0.45,
  );
  await expect(drawTool).toHaveClass(/active/);
  await expect(page.locator(".object-row")).toHaveCount(1);
  await page.mouse.move(
    bounds.x + bounds.width * 0.55,
    bounds.y + bounds.height * 0.35,
  );
  await page.mouse.down();
  await page.mouse.move(
    bounds.x + bounds.width * 0.7,
    bounds.y + bounds.height * 0.5,
    { steps: 8 },
  );
  await page.mouse.up();
  await expect(page.locator(".object-row")).toHaveCount(2);
  await expect(drawTool).toHaveClass(/active/);
  await page
    .getByRole("button", { name: "Selecionar · V", exact: true })
    .click();
  await page.touchscreen.tap(
    bounds.x + bounds.width * 0.3,
    bounds.y + bounds.height * 0.45,
  );
  await expect(
    page.getByRole("button", { name: "Selecionar · V", exact: true }),
  ).toHaveClass(/active/);
  await expect(page.locator(".object-main").first().locator("..")).toHaveClass(
    /selected/,
  );
});
