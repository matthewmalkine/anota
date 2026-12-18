import type { Job } from "./types";

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export function uploadArchive(
  projectId: string,
  file: File,
  onProgress: (percent: number) => void,
): Promise<Job> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("POST", `/api/v1/projects/${projectId}/imports`);
    request.responseType = "json";
    request.setRequestHeader("X-CSRF-Token", csrf());
    request.upload.onprogress = (event) => {
      if (event.lengthComputable)
        onProgress(Math.round((event.loaded / event.total) * 100));
    };
    request.onerror = () =>
      reject(
        new Error(
          "Falha no envio do ZIP. Verifique sua conexão e tente novamente.",
        ),
      );
    request.onabort = () => reject(new Error("Envio do ZIP interrompido."));
    request.onload = () => {
      if (request.status >= 200 && request.status < 300)
        resolve(request.response as Job);
      else {
        if (request.status === 401)
          window.dispatchEvent(new Event("session-expired"));
        const detail =
          typeof request.response?.detail === "string"
            ? request.response.detail
            : request.status === 413
              ? "O ZIP excede o limite de upload do servidor."
              : "Não foi possível enviar o ZIP. Tente novamente.";
        reject(new ApiError(request.status, detail));
      }
    };
    const body = new FormData();
    body.append("file", file);
    request.send(body);
  });
}

function csrf() {
  return (
    document.cookie
      .split("; ")
      .find((row) => row.startsWith("anota_csrf="))
      ?.split("=")[1] || ""
  );
}

export async function api<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body && !(options.body instanceof FormData))
    headers.set("Content-Type", "application/json");
  if (options.method && !["GET", "HEAD"].includes(options.method))
    headers.set("X-CSRF-Token", csrf());
  const response = await fetch(`/api/v1${path}`, {
    ...options,
    headers,
    credentials: "same-origin",
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    const detail =
      typeof data.detail === "string"
        ? data.detail
        : Array.isArray(data.detail)
          ? data.detail.map((x: { msg: string }) => x.msg).join("; ")
          : "Não foi possível concluir a operação.";
    if (response.status === 401 && path !== "/auth/login")
      window.dispatchEvent(new Event("session-expired"));
    throw new ApiError(response.status, detail);
  }
  return response.status === 204 ? (undefined as T) : response.json();
}

export const json = (method: string, value?: unknown): RequestInit => ({
  method,
  body: value === undefined ? undefined : JSON.stringify(value),
});
export const fileUrl = (id: string, thumbnail = false) =>
  `/api/v1/images/${id}/file${thumbnail ? "?thumbnail=true" : ""}`;
export const errorMessage = (e: unknown) =>
  e instanceof Error ? e.message : "Ocorreu um erro. Tente novamente.";
