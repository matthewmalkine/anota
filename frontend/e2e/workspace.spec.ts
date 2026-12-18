import { readFileSync } from "node:fs";
import { test, expect } from "@playwright/test";

test.describe.configure({ mode: "serial" });

// Small deterministic PNG fixture; browser upload is exercised through a real multipart request.
const png = readFileSync(new URL("./fixtures/components.png", import.meta.url));
const zip = readFileSync(new URL("./fixtures/images.zip", import.meta.url));

test("ZIP images upload, report and idempotent reimport", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");
  await page.getByLabel("E-mail", { exact: true }).fill("admin@anota.test");
  await page.getByLabel("Senha", { exact: true }).fill("browser-test-password");
  await page.getByRole("button", { name: /Entrar no workspace/ }).click();
  await expect(
    page.getByRole("heading", { name: "Projetos", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Novo projeto", exact: true }).click();
  await page.getByLabel("Nome do projeto").fill("Imagens por ZIP");
  await page
    .getByRole("button", { name: "Criar projeto", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Imagens por ZIP", exact: true }),
  ).toBeVisible();
  for (let attempt = 0; attempt < 2; attempt++) {
    await page
      .getByRole("button", { name: "Enviar imagens", exact: true })
      .click();
    await page.getByRole("button", { name: /^Arquivo ZIP/ }).click();
    await page.locator('input[accept^=".zip"]').setInputFiles({
      name: "imagens.zip",
      mimeType: "application/zip",
      buffer: zip,
    });
    await page.getByRole("button", { name: "Enviar ZIP", exact: true }).click();
    await expect(
      page.getByText("Importação finalizada", { exact: true }),
    ).toBeVisible({ timeout: 15000 });
    await expect(
      page.getByRole("dialog").locator(".import-summary strong"),
    ).toHaveText(attempt === 0 ? ["2", "0", "1", "1"] : ["0", "2", "1", "1"]);
    await expect(
      page
        .getByRole("dialog")
        .getByText("lote/corrompida.jpg", { exact: true }),
    ).toBeVisible();
    const downloadPromise = page.waitForEvent("download");
    await page
      .getByRole("link", { name: "Baixar relatório CSV", exact: true })
      .click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/^importacao-.*\.csv$/);
    if (attempt === 0)
      await page.screenshot({
        path: "test-results/zip-import.png",
        fullPage: true,
      });
    await page.getByRole("button", { name: "Concluir", exact: true }).click();
    await expect(page.locator(".image-card")).toHaveCount(2);
  }
  await page.getByRole("link", { name: "peca-A.png", exact: true }).click();
  await expect(page.locator(".editor-file strong")).toHaveText(
    "lote/subpasta/peca-A.png",
  );
  await page.getByRole("link", { name: "Voltar ao projeto" }).click();
  await page.getByRole("button", { name: "Execuções", exact: true }).click();
  await expect(
    page.getByText("Importação de imagens ZIP", { exact: true }),
  ).toHaveCount(2);
  expect(errors).toEqual([]);
});

test("project → upload → draw → edit → save → export", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");
  await page.getByLabel("E-mail", { exact: true }).fill("admin@anota.test");
  await page.getByLabel("Senha", { exact: true }).fill("browser-test-password");
  await page.getByRole("button", { name: /Entrar no workspace/ }).click();
  await expect(
    page.getByRole("heading", { name: "Projetos", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Novo projeto", exact: true }).click();
  await page.getByLabel("Nome do projeto").fill("Inspeção de peças");
  await page
    .getByLabel("Descrição")
    .fill("Detecção e revisão de componentes na linha de produção.");
  await page
    .getByRole("button", { name: "Criar projeto", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Inspeção de peças", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: /^Labels/ }).click();
  await page.getByRole("button", { name: "Nova label", exact: true }).click();
  await page.getByLabel("Nome", { exact: true }).fill("componente");
  await page.getByRole("button", { name: "Criar label", exact: true }).click();
  await expect(page.getByText("componente", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Imagens", exact: true }).click();
  await page
    .getByRole("button", { name: "Enviar imagens", exact: true })
    .click();
  await page
    .locator('input[type="file"]')
    .nth(1)
    .setInputFiles([
      { name: "peca-001.png", mimeType: "image/png", buffer: png },
      { name: "peca-002.png", mimeType: "image/png", buffer: png },
    ]);
  await page.getByRole("button", { name: "Enviar 2 imagens" }).click();
  await expect(
    page.getByText("Envio finalizado", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText(/2 imagens disponíveis no projeto/),
  ).toBeVisible();
  await page.getByRole("button", { name: "Concluir", exact: true }).click();
  await expect(page.locator(".image-card")).toHaveCount(2);
  await page.screenshot({ path: "test-results/project.png", fullPage: true });
  await page.getByRole("link", { name: "peca-001.png", exact: true }).click();
  await expect(page.locator(".konvajs-content canvas")).toBeVisible();
  const canvas = page.locator(".konvajs-content");
  const bounds = (await canvas.boundingBox())!;
  await page.mouse.move(
    bounds.x + bounds.width * 0.33,
    bounds.y + bounds.height * 0.4,
  );
  await page.mouse.down();
  await page.mouse.move(
    bounds.x + bounds.width * 0.66,
    bounds.y + bounds.height * 0.6,
    { steps: 10 },
  );
  await page.mouse.up();
  await expect(page.locator(".object-row")).toHaveCount(1);
  await page.getByLabel("Caixa width", { exact: true }).fill("250");
  await expect(
    page.getByText("Alterações não salvas", { exact: true }),
  ).toBeVisible();
  const savedResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "PUT" &&
      response.url().endsWith("/annotations"),
  );
  await page.getByRole("button", { name: "Salvar", exact: true }).click();
  const savedAnnotation = await (await savedResponse).json();
  expect(savedAnnotation.boxes[0].width).toBe(250);
  await expect(page.getByText("Tudo salvo", { exact: true })).toBeVisible();
  await expect(
    page.getByText("Anotação salva e TXT atualizado.", { exact: true }),
  ).toBeVisible();
  await page.screenshot({ path: "test-results/editor.png", fullPage: true });
  await page.reload();
  await expect(page.locator(".object-row")).toHaveCount(1);
  await page.getByRole("button", { name: "Próxima", exact: true }).click();
  await expect(page.locator(".editor-file strong")).toHaveText("peca-002.png");
  await page.getByRole("button", { name: "Salvar", exact: true }).click();
  await expect(
    page.getByText("Imagem confirmada sem objetos. TXT vazio criado.", {
      exact: true,
    }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Voltar ao projeto" }).click();
  await page.getByRole("button", { name: "Exportar YOLO" }).click();
  await page.getByRole("button", { name: "Preparar ZIP" }).click();
  await expect(page.getByRole("link", { name: "Baixar ZIP" })).toBeVisible({
    timeout: 20000,
  });
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("link", { name: "Baixar ZIP" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/anota-.*\.zip/);
  await page.screenshot({ path: "test-results/export.png", fullPage: true });
  await page.getByRole("link", { name: "Projetos", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Projetos", exact: true }),
  ).toBeVisible();
  await page.screenshot({ path: "test-results/dashboard.png", fullPage: true });
  expect(errors).toEqual([]);
});

test("predictions need an explicit save and confirmed boxes are preserved", async ({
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
      data: { name: "Revisão assistida" },
    })
  ).json();
  const label = await (
    await page.request.post(`/api/v1/projects/${project.id}/labels`, {
      headers,
      data: { name: "componente" },
    })
  ).json();
  const image = await (
    await page.request.post(`/api/v1/projects/${project.id}/images`, {
      headers,
      multipart: {
        relative_path: "review.png",
        file: { name: "review.png", mimeType: "image/png", buffer: png },
      },
    })
  ).json();
  await page.route(`**/api/v1/images/${image.id}`, async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.predictions = [
      {
        id: "prediction-test",
        job_id: "job-test",
        source: "local",
        created_at: Date.now() / 1000,
        boxes: [
          {
            id: "predicted-box",
            label_id: label.id,
            x: 150,
            y: 150,
            width: 250,
            height: 200,
            confidence: 0.91,
          },
        ],
      },
    ];
    await route.fulfill({ response, json: body });
  });
  await page.goto(`/projects/${project.id}/annotate/${image.id}`);
  await expect(page.locator(".object-row")).toHaveCount(1);
  const before = await (
    await page.request.get(`/api/v1/images/${image.id}`)
  ).json();
  expect(before.status).toBe("pending");
  expect(before.boxes).toEqual([]);
  await page.getByRole("button", { name: "Salvar", exact: true }).click();
  await expect(page.getByText("Tudo salvo", { exact: true })).toBeVisible();
  const after = await (
    await page.request.get(`/api/v1/images/${image.id}`)
  ).json();
  expect(after.boxes).toHaveLength(1);
  expect(after.boxes[0].label_id).toBe(label.id);
  await page.reload();
  await expect(page.locator(".object-row")).toHaveCount(1);
  await page
    .getByLabel("Execução de sugestões")
    .selectOption("prediction-test");
  await expect(page.locator(".object-row")).toHaveCount(1);
  await page
    .getByRole("button", { name: "Adicionar caixas desta execução" })
    .click();
  await expect(page.locator(".object-row")).toHaveCount(2);
  await expect(
    page.getByRole("button", { name: "Sugestões incluídas nesta revisão" }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "Salvar", exact: true }).click();
  await expect(page.getByText("Tudo salvo", { exact: true })).toBeVisible();
});

test("draw multiple boxes continuously and change labels without relabelling previous boxes", async ({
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
      data: { name: "Várias caixas" },
    })
  ).json();
  const component = await (
    await page.request.post(`/api/v1/projects/${project.id}/labels`, {
      headers,
      data: { name: "componente" },
    })
  ).json();
  const defect = await (
    await page.request.post(`/api/v1/projects/${project.id}/labels`, {
      headers,
      data: { name: "defeito" },
    })
  ).json();
  const image = await (
    await page.request.post(`/api/v1/projects/${project.id}/images`, {
      headers,
      multipart: {
        relative_path: "multiple.png",
        file: { name: "multiple.png", mimeType: "image/png", buffer: png },
      },
    })
  ).json();
  await page.request.post(`/api/v1/projects/${project.id}/images`, {
    headers,
    multipart: {
      relative_path: "next.png",
      file: { name: "next.png", mimeType: "image/png", buffer: png },
    },
  });
  await page.goto(`/projects/${project.id}/annotate/${image.id}`);
  await expect(page.locator(".konvajs-content canvas")).toBeVisible();
  const drawTool = page.getByRole("button", {
    name: "Desenhar caixa · B",
    exact: true,
  });
  await expect(drawTool).toHaveClass(/active/);
  const canvas = (await page.locator(".konvajs-content").boundingBox())!;
  const draw = async (x: number, y: number) => {
    await page.mouse.move(
      canvas.x + canvas.width * x,
      canvas.y + canvas.height * y,
    );
    await page.mouse.down();
    await page.mouse.move(
      canvas.x + canvas.width * (x + 0.12),
      canvas.y + canvas.height * (y + 0.1),
      { steps: 8 },
    );
    await page.mouse.up();
  };
  await draw(0.2, 0.38);
  await expect(page.locator(".object-row")).toHaveCount(1);
  await expect(
    page.getByRole("button", { name: "Desenhar caixa · B", exact: true }),
  ).toHaveClass(/active/);
  await page.getByRole("button", { name: /^defeito/ }).click();
  await expect(page.locator(".object-main strong")).toHaveText(["componente"]);
  await draw(0.4, 0.5);
  await expect(drawTool).toHaveClass(/active/);
  await draw(0.6, 0.38);
  await expect(drawTool).toHaveClass(/active/);
  await expect(page.locator(".object-main strong")).toHaveText([
    "componente",
    "defeito",
    "defeito",
  ]);
  await page.getByRole("button", { name: "Salvar", exact: true }).click();
  await expect(page.getByText("Tudo salvo", { exact: true })).toBeVisible();
  const saved = await (
    await page.request.get(`/api/v1/images/${image.id}`)
  ).json();
  expect(saved.boxes.map((box: { label_id: string }) => box.label_id)).toEqual([
    component.id,
    defect.id,
    defect.id,
  ]);
  await page.reload();
  await expect(page.locator(".object-row")).toHaveCount(3);
  await expect(drawTool).toHaveClass(/active/);
  await page
    .getByRole("button", { name: "Selecionar · V", exact: true })
    .click();
  await page.getByRole("button", { name: "Próxima", exact: true }).click();
  await expect(page.locator(".editor-file strong")).toHaveText("next.png");
  await expect(drawTool).toHaveClass(/active/);
});

test("unsaved changes block navigation and shortcuts work", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByLabel("E-mail", { exact: true }).fill("admin@anota.test");
  await page.getByLabel("Senha", { exact: true }).fill("browser-test-password");
  await page.getByRole("button", { name: /Entrar no workspace/ }).click();
  await page
    .getByRole("heading", { name: "Inspeção de peças", exact: true })
    .click();
  await page.getByRole("link", { name: "peca-001.png", exact: true }).click();
  await expect(page.locator(".object-row")).toHaveCount(1);
  await page.locator(".object-main").click();
  await page.keyboard.press("Delete");
  await expect(page.locator(".object-row")).toHaveCount(0);
  await page.keyboard.press("Control+z");
  await expect(page.locator(".object-row")).toHaveCount(1);
  await page.keyboard.press("Control+Shift+z");
  await expect(page.locator(".object-row")).toHaveCount(0);
  await page.getByRole("link", { name: "Voltar ao projeto" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.getByRole("button", { name: "Continuar editando" }).click();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  await page.getByRole("link", { name: "Voltar ao projeto" }).click();
  await page.getByRole("button", { name: "Descartar e sair" }).click();
  await expect(
    page.getByRole("heading", { name: "Inspeção de peças", exact: true }),
  ).toBeVisible();
});
