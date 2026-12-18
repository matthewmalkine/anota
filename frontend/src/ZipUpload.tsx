import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, FileArchive, Upload } from "lucide-react";
import { api, errorMessage, json, uploadArchive } from "./api";
import type { Job } from "./types";
import { Badge, Button, Progress, useToast } from "./ui";

export function ImportSummary({ job }: { job: Job }) {
  return (
    <div className="import-summary">
      <div>
        <strong>{job.imported ?? 0}</strong>
        <span>importadas</span>
      </div>
      <div>
        <strong>{job.duplicates ?? 0}</strong>
        <span>reutilizadas</span>
      </div>
      <div>
        <strong>{job.skipped ?? 0}</strong>
        <span>ignorados</span>
      </div>
      <div>
        <strong className={job.failed ? "text-error" : ""}>{job.failed}</strong>
        <span>falhas</span>
      </div>
    </div>
  );
}

export function ZipUpload({
  projectId,
  maxMb,
  onBusy,
  onClose,
  onJobs,
}: {
  projectId: string;
  maxMb: number;
  onBusy: (busy: boolean) => void;
  onClose: () => void;
  onJobs: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false),
    [percent, setPercent] = useState(0);
  const [error, setError] = useState(""),
    [submitted, setSubmitted] = useState<Job | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const client = useQueryClient(),
    toast = useToast();
  const query = useQuery({
    queryKey: ["job", submitted?.id || ""],
    queryFn: () => api<Job>(`/jobs/${submitted!.id}`),
    enabled: !!submitted,
    initialData: submitted || undefined,
    staleTime: 0,
    refetchInterval: (q) =>
      ["queued", "running"].includes(q.state.data?.status || "queued")
        ? 1500
        : false,
  });
  const job = query.data || submitted;
  const running = !!job && ["queued", "running"].includes(job.status);
  useEffect(() => {
    onBusy(uploading);
    return () => onBusy(false);
  }, [uploading, onBusy]);
  useEffect(() => {
    if (!job) return;
    void client.invalidateQueries({ queryKey: ["images", projectId] });
    void client.invalidateQueries({ queryKey: ["project", projectId] });
    void client.invalidateQueries({ queryKey: ["projects"] });
    void client.invalidateQueries({ queryKey: ["jobs", projectId] });
  }, [job?.id, job?.completed, job?.failed, job?.status, client, projectId]);
  const send = async () => {
    if (!file) return;
    setError("");
    if (file.size > maxMb * 1024 * 1024) {
      setError(`O ZIP excede o limite de ${maxMb} MB.`);
      return;
    }
    setUploading(true);
    setPercent(0);
    try {
      const result = await uploadArchive(projectId, file, setPercent);
      setSubmitted(result);
      toast(
        "ZIP recebido. A importação pode continuar com esta janela fechada.",
      );
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setUploading(false);
    }
  };
  const cancel = async () => {
    if (!job) return;
    setCancelling(true);
    try {
      await api(`/jobs/${job.id}/cancel`, json("POST"));
      await client.invalidateQueries({ queryKey: ["job", job.id] });
    } catch (e) {
      toast(errorMessage(e), true);
    } finally {
      setCancelling(false);
    }
  };
  return (
    <div className="zip-upload">
      {!job && (
        <>
          <input
            ref={input}
            type="file"
            accept=".zip,application/zip,application/x-zip-compressed"
            hidden
            disabled={uploading}
            onChange={(e) => {
              setFile(e.target.files?.[0] || null);
              setError("");
              setPercent(0);
            }}
          />
          <button
            className="file-select"
            type="button"
            disabled={uploading}
            onClick={() => input.current?.click()}
          >
            <FileArchive size={30} />
            <strong>{file?.name || "Selecionar arquivo ZIP"}</strong>
            <span>
              {file
                ? `${(file.size / 1024 / 1024).toFixed(1)} MB`
                : `Até ${maxMb} MB · JPEG, PNG e WebP em subpastas`}
            </span>
          </button>
          <div className="info-banner">
            <FileArchive size={18} />
            <p>
              O servidor importa as imagens em segundo plano. TXT e outros
              arquivos são ignorados. Imagens idênticas no mesmo caminho são
              reutilizadas.
            </p>
          </div>
        </>
      )}
      {uploading && (
        <div className="upload-progress" role="status">
          <div>
            <strong>
              {percent === 100
                ? "Arquivo enviado. Confirmando recebimento…"
                : "Enviando ZIP ao servidor…"}
            </strong>
            <span>{percent}%</span>
          </div>
          <Progress value={percent} />
          <p>Mantenha esta janela aberta até o recebimento ser confirmado.</p>
        </div>
      )}
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      {job && (
        <>
          <div className="export-summary">
            <FileArchive size={25} />
            <div>
              <strong>
                {String(job.config.filename || file?.name || "Importação ZIP")}
              </strong>
              <span>Processamento no servidor</span>
            </div>
            <Badge status={job.status} />
          </div>
          <div className="upload-progress" role="status">
            <div>
              <strong>
                {running
                  ? "Importando imagens…"
                  : job.status === "cancelled"
                    ? "Importação cancelada"
                    : job.status === "failed"
                      ? "Importação interrompida"
                      : "Importação finalizada"}
              </strong>
              <span>
                {job.completed + job.failed} / {job.total} arquivos
              </span>
            </div>
            <Progress
              value={
                job.total ? ((job.completed + job.failed) / job.total) * 100 : 0
              }
            />
          </div>
          <ImportSummary job={job} />
          {job.error && <p className="inline-error">{job.error}</p>}
          {query.error && (
            <p className="inline-error">
              Não foi possível atualizar o progresso. A importação continua no
              servidor.{" "}
              <button
                type="button"
                className="text-link"
                onClick={() => void query.refetch()}
              >
                Tentar novamente
              </button>
            </p>
          )}
          {!!job.errors?.length && (
            <div className="upload-errors">
              <strong>Arquivos rejeitados</strong>
              {job.errors.map((item, index) => (
                <p key={index}>
                  <b>{item.path}</b> — {item.error}
                </p>
              ))}
            </div>
          )}
          <p className="muted">
            {running
              ? "Você pode fechar esta janela e acompanhar o progresso na aba Execuções."
              : job.failed || job.status !== "completed"
                ? "As imagens já importadas foram preservadas. Para continuar, envie o ZIP novamente; arquivos idênticos serão reutilizados."
                : "As imagens estão disponíveis no projeto para anotação."}
          </p>
          {!running && (
            <a
              className="button secondary import-report"
              href={`/api/v1/jobs/${job.id}/report`}
            >
              <Download size={15} /> Baixar relatório CSV
            </a>
          )}
        </>
      )}
      <div className="modal-actions">
        <Button variant="secondary" disabled={uploading} onClick={onClose}>
          {job ? (running ? "Fechar e continuar" : "Concluir") : "Cancelar"}
        </Button>
        {job ? (
          <>
            {running && (
              <Button
                variant="secondary"
                busy={cancelling}
                disabled={job.cancel_requested}
                onClick={() => void cancel()}
              >
                {job.cancel_requested ? "Cancelando…" : "Cancelar importação"}
              </Button>
            )}
            <Button onClick={onJobs}>Ver execuções</Button>
          </>
        ) : (
          <Button busy={uploading} disabled={!file} onClick={() => void send()}>
            <Upload size={16} /> Enviar ZIP
          </Button>
        )}
      </div>
    </div>
  );
}
