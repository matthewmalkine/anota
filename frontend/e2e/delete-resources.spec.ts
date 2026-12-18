import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

test("admin deletes image, archived project and model from the interface", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByLabel("E-mail", { exact: true }).fill("admin@anota.test");
  await page.getByLabel("Senha", { exact: true }).fill("browser-test-password");
  await page.getByRole("button", { name: /Entrar no workspace/ }).click();
  await expect(page.getByRole("heading", { name: "Projetos" })).toBeVisible();
  const cookies = await page.context().cookies();
  const headers = {
    "X-CSRF-Token": cookies.find((cookie) => cookie.name === "anota_csrf")!
      .value,
  };
  const projectResponse = await page.request.post("/api/v1/projects", {
    headers,
    data: { name: "Projeto para excluir" },
  });
  expect(projectResponse.ok()).toBeTruthy();
  const project = await projectResponse.json();
  const imageResponse = await page.request.post(
    `/api/v1/projects/${project.id}/images`,
    {
      headers,
      multipart: {
        relative_path: "descartar.png",
        file: {
          name: "descartar.png",
          mimeType: "image/png",
          buffer: readFileSync(
            new URL("./fixtures/components.png", import.meta.url),
          ),
        },
      },
    },
  );
  expect(imageResponse.ok()).toBeTruthy();
  await page.goto(`/projects/${project.id}`);
  await expect(
    page.getByRole("link", { name: "descartar.png", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Excluir imagem descartar.png" })
    .click();
  await expect(page.getByRole("dialog")).toContainText("descartar.png");
  await page.getByRole("button", { name: "Cancelar" }).click();
  await expect(
    page.getByRole("link", { name: "descartar.png", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Excluir imagem descartar.png" })
    .click();
  await page.getByRole("button", { name: "Excluir permanentemente" }).click();
  await expect(
    page.getByRole("link", { name: "descartar.png", exact: true }),
  ).toHaveCount(0);

  const fixture = readFileSync(
    new URL("./fixtures/components.png", import.meta.url),
  );
  for (const filename of ["lote-a.png", "lote-b.png"]) {
    const response = await page.request.post(
      `/api/v1/projects/${project.id}/images`,
      {
        headers,
        multipart: {
          relative_path: filename,
          file: { name: filename, mimeType: "image/png", buffer: fixture },
        },
      },
    );
    expect(response.ok()).toBeTruthy();
  }
  await page.reload();
  const selectPage = page.getByRole("checkbox", {
    name: "Selecionar todas desta página",
  });
  await selectPage.check();
  await expect(
    page.getByRole("checkbox", { name: "Selecionar lote-a.png" }),
  ).toBeChecked();
  await expect(
    page.getByRole("checkbox", { name: "Selecionar lote-b.png" }),
  ).toBeChecked();
  await page.getByRole("checkbox", { name: "Selecionar lote-a.png" }).uncheck();
  expect(
    await selectPage.evaluate((node: HTMLInputElement) => node.indeterminate),
  ).toBe(true);
  await page.getByRole("button", { name: "Limpar seleção" }).click();
  await expect(
    page.getByRole("checkbox", { name: "Selecionar lote-b.png" }),
  ).not.toBeChecked();
  await selectPage.check();
  await page.getByRole("button", { name: "Excluir selecionadas" }).click();
  await expect(page.getByRole("dialog")).toContainText(
    "Excluir 2 imagens selecionadas?",
  );
  await page.getByRole("button", { name: "Cancelar" }).click();
  await expect(
    page.getByRole("checkbox", { name: "Selecionar lote-a.png" }),
  ).toBeChecked();
  await page.getByRole("button", { name: "Excluir selecionadas" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Excluir selecionadas" })
    .click();
  await expect(
    page.getByRole("link", { name: "lote-a.png", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "lote-b.png", exact: true }),
  ).toHaveCount(0);

  await page.getByRole("button", { name: "Configurações" }).click();
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Arquivar projeto" }).click();
  await expect(
    page.getByRole("button", { name: "Excluir projeto" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Excluir projeto" }).click();
  const confirm = page.getByRole("dialog");
  await expect(
    confirm.getByRole("button", { name: "Excluir permanentemente" }),
  ).toBeDisabled();
  await confirm
    .getByRole("textbox", { name: "Digite o nome do projeto para confirmar" })
    .fill("Projeto para excluir");
  await confirm
    .getByRole("button", { name: "Excluir permanentemente" })
    .click();
  await expect(page.getByRole("heading", { name: "Projetos" })).toBeVisible();
  await page.getByRole("button", { name: /Arquivados/ }).click();
  await expect(page.getByText("Projeto para excluir")).toHaveCount(0);

  const modelResponse = await page.request.post("/api/v1/models", {
    headers,
    multipart: {
      name: "Modelo descartável",
      file: {
        name: "descartar.onnx",
        mimeType: "application/octet-stream",
        buffer: Buffer.from("invalid onnx"),
      },
    },
  });
  expect(modelResponse.ok()).toBeTruthy();
  await page.goto("/models");
  await expect(
    page.getByRole("heading", { name: "Modelo descartável" }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Excluir modelo Modelo descartável" })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Excluir permanentemente" })
    .click();
  await expect(
    page.getByRole("heading", { name: "Modelo descartável" }),
  ).toHaveCount(0);
});
