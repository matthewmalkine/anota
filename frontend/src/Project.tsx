import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Link,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router-dom";
import {
  Archive,
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Cpu,
  Code2,
  Download,
  FileArchive,
  FolderOpen,
  Image,
  Layers3,
  Play,
  Plus,
  RefreshCw,
  Search,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Tag,
  Trash2,
  Upload,
  Users,
  X,
} from "lucide-react";
import { api, errorMessage, fileUrl, json } from "./api";
import { ImportSummary, ZipUpload } from "./ZipUpload";
import { DeleteConfirm } from "./DeleteConfirm";
import type {
  Binding,
  DetectionModel,
  ImagePage,
  Job,
  Label,
  Me,
  Project,
  User,
} from "./types";
import {
  Badge,
  Button,
  date,
  Empty,
  ErrorState,
  Loading,
  Modal,
  Progress,
  useToast,
} from "./ui";

export function ProjectPage({ me }: { me: Me }) {
  const { projectId: id = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") || "images";
  const project = useQuery({
    queryKey: ["project", id],
    queryFn: () => api<Project>(`/projects/${id}`),
  });
  const labels = useQuery({
    queryKey: ["labels", id],
    queryFn: () => api<Label[]>(`/projects/${id}/labels`),
  });
  if (project.isPending) return <Loading />;
  if (project.error) return <ErrorState error={project.error} />;
  const p = project.data!;
  const tabs = [
    ["images", "Imagens", Image],
    ["labels", "Labels", Tag],
    ["models", "Modelos", Cpu],
    ["jobs", "Execuções", Play],
    ...(p.can_manage ? [["settings", "Configurações", Settings] as const] : []),
  ] as const;
  return (
    <>
      <Link to="/" className="back-link">
        <ArrowLeft size={15} /> Todos os projetos
      </Link>
      <div className="page-heading project-heading">
        <div>
          <span className="eyebrow">PROJETO / DETECÇÃO DE OBJETOS</span>
          <h1>
            {p.name}
            <span aria-hidden="true" className="title-dot">
              .
            </span>
            {p.archived && <span className="badge">Arquivado</span>}
          </h1>
          <p>{p.description || "Seu dataset, um objeto de cada vez."}</p>
        </div>
        <div className="project-summary">
          <span>
            <strong>{p.total}</strong> imagens
          </span>
          <i />
          <span>
            <strong>
              {p.total ? Math.round((p.annotated / p.total) * 100) : 0}%
            </strong>{" "}
            anotadas
          </span>
        </div>
      </div>
      <div className="project-tabs tabs">
        {tabs.map(([key, name, Icon]) => (
          <button
            key={key}
            className={tab === key ? "selected" : ""}
            onClick={() => setParams({ tab: key })}
          >
            <Icon size={16} />
            {name}
            {key === "labels" && (
              <span>{labels.data?.filter((x) => !x.archived).length || 0}</span>
            )}
          </button>
        ))}
      </div>
      {labels.error && (
        <ErrorState error={labels.error} retry={() => void labels.refetch()} />
      )}
      {tab === "images" && (
        <ImageGrid
          project={p}
          me={me}
          labels={labels.data || []}
          onJobs={() => setParams({ tab: "jobs" })}
        />
      )}{" "}
      {tab === "labels" && (
        <LabelsPanel project={p} labels={labels.data || []} />
      )}{" "}
      {tab === "models" && (
        <ModelSettings project={p} labels={labels.data || []} />
      )}{" "}
      {tab === "jobs" && <JobsPanel projectId={id} canManage={p.can_manage} />}{" "}
      {tab === "settings" && p.can_manage && <ProjectSettings project={p} />}
    </>
  );
}

function ImageGrid({
  project,
  me,
  labels,
  onJobs,
}: {
  project: Project;
  me: Me;
  labels: Label[];
  onJobs: () => void;
}) {
  const [q, setQ] = useState(""),
    [status, setStatus] = useState("all"),
    [page, setPage] = useState(1);
  const [upload, setUpload] = useState(false),
    [predict, setPredict] = useState(false),
    [exporting, setExporting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [deleting, setDeleting] = useState<ImagePage["items"][number] | null>(
    null,
  );
  const [deletingSelected, setDeletingSelected] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkDone, setBulkDone] = useState(0);
  const client = useQueryClient();
  const toast = useToast();
  const query = useQuery({
    queryKey: ["images", project.id, page, q, status],
    queryFn: () =>
      api<ImagePage>(
        `/projects/${project.id}/images?page=${page}&q=${encodeURIComponent(q)}&status=${status}`,
      ),
    refetchInterval: 10000,
  });
  const images = query.data?.items || [];
  const selectedCount = selected.size;
  const selectedOnPage = images.filter((image) =>
    selected.has(image.id),
  ).length;
  const allOnPageSelected =
    images.length > 0 && selectedOnPage === images.length;
  const deleteSelected = async () => {
    const ids = [...selected];
    const removed: string[] = [];
    let failure: string | null = null;
    setBulkBusy(true);
    setBulkDone(0);
    for (const id of ids) {
      try {
        await api(`/projects/${project.id}/images/${id}`, { method: "DELETE" });
        removed.push(id);
        setBulkDone(removed.length);
      } catch (error) {
        failure = errorMessage(error);
        break;
      }
    }
    if (removed.length) {
      const removedIds = new Set(removed);
      setSelected((old) => {
        const next = new Set(old);
        for (const id of removedIds) next.delete(id);
        return next;
      });
      if (page > 1 && images.every((image) => removedIds.has(image.id)))
        setPage(1);
      void client.invalidateQueries({ queryKey: ["images", project.id] });
      void client.invalidateQueries({ queryKey: ["project", project.id] });
      void client.invalidateQueries({ queryKey: ["projects"] });
    }
    setBulkBusy(false);
    setDeletingSelected(false);
    toast(
      failure
        ? `${removed.length} de ${ids.length} imagens excluídas. ${failure}`
        : `${removed.length} imagens excluídas.`,
      Boolean(failure),
    );
  };
  return (
    <>
      <div className="dataset-toolbar">
        <div className="toolbar-controls">
          <div className="image-search-controls">
            <div className="search-box">
              <Search size={16} />
              <input
                aria-label="Buscar imagens"
                placeholder="Buscar imagem…"
                value={q}
                onChange={(e) => {
                  setQ(e.target.value);
                  setPage(1);
                }}
              />
            </div>
            <label className="select-page-images">
              <input
                type="checkbox"
                ref={(node) => {
                  if (node)
                    node.indeterminate =
                      selectedOnPage > 0 && !allOnPageSelected;
                }}
                checked={allOnPageSelected}
                disabled={!images.length}
                onChange={(event) => {
                  const checked = event.target.checked;
                  setSelected((old) => {
                    const next = new Set(old);
                    for (const image of images) {
                      if (checked) next.add(image.id);
                      else next.delete(image.id);
                    }
                    return next;
                  });
                }}
              />
              Selecionar todas desta página
            </label>
          </div>
          <label className="filter-select">
            <SlidersHorizontal size={15} />
            <select
              aria-label="Estado das imagens"
              value={status}
              onChange={(e) => {
                setStatus(e.target.value);
                setPage(1);
              }}
            >
              <option value="all">Todas as imagens</option>
              <option value="pending">Pendentes</option>
              <option value="suggested">Com sugestões</option>
              <option value="annotated">Anotadas</option>
            </select>
          </label>
        </div>
        <div className="toolbar-controls">
          <Button
            variant="secondary"
            onClick={() => setExporting(true)}
            disabled={project.annotated < 2}
          >
            <Download size={16} /> Exportar YOLO
          </Button>
          <Button
            variant="secondary"
            onClick={() => setPredict(true)}
            disabled={
              !project.total ||
              project.archived ||
              !labels.some((l) => !l.archived)
            }
          >
            <Sparkles size={16} /> Pré-anotar
          </Button>
          {project.can_manage && (
            <Button onClick={() => setUpload(true)} disabled={project.archived}>
              <Upload size={16} /> Enviar imagens
            </Button>
          )}
        </div>
      </div>
      {selectedCount > 0 && (
        <div className="selection-bar">
          <span>
            <Check size={15} /> {selectedCount} imagens selecionadas
          </span>
          <button onClick={() => setPredict(true)} disabled={project.archived}>
            Pré-anotar seleção <Sparkles size={14} />
          </button>
          {project.can_manage && !project.archived && (
            <button
              className="selection-delete"
              onClick={() => setDeletingSelected(true)}
            >
              Excluir selecionadas <Trash2 size={14} />
            </button>
          )}
          <button onClick={() => setSelected(new Set())}>
            Limpar seleção <X size={14} />
          </button>
        </div>
      )}
      {!labels.length && (
        <div className="info-banner">
          <Tag size={18} />
          <p>
            Antes de anotar,{" "}
            <Link to={`?tab=labels`}>cadastre as labels do projeto</Link>. Elas
            definem os objetos que você vai identificar.
          </p>
        </div>
      )}
      {query.isPending ? (
        <Loading />
      ) : query.error ? (
        <ErrorState error={query.error} retry={() => void query.refetch()} />
      ) : images.length ? (
        <>
          <div className="image-grid">
            {images.map((image) => (
              <div
                key={image.id}
                className={`image-card ${selected.has(image.id) ? "is-selected" : ""}`}
              >
                <Link
                  to={`/projects/${project.id}/annotate/${image.id}`}
                  className="image-preview"
                >
                  <img
                    loading="lazy"
                    src={fileUrl(image.id, true)}
                    alt={image.relative_path}
                  />
                  <span className="image-overlay">
                    Abrir no editor <ArrowRight size={16} />
                  </span>
                </Link>
                <input
                  type="checkbox"
                  className="image-checkbox"
                  aria-label={`Selecionar ${image.relative_path}`}
                  checked={selected.has(image.id)}
                  onChange={(e) =>
                    setSelected((old) => {
                      const next = new Set(old);
                      if (e.target.checked) next.add(image.id);
                      else next.delete(image.id);
                      return next;
                    })
                  }
                />
                <div className="image-card-details">
                  <Link
                    title={image.relative_path}
                    to={`/projects/${project.id}/annotate/${image.id}`}
                  >
                    {image.relative_path.split("/").pop()}
                  </Link>
                  <div>
                    <span>
                      {image.width} × {image.height}
                    </span>
                    <Badge
                      status={
                        image.status === "pending" && image.has_predictions
                          ? "suggested"
                          : image.status
                      }
                    />
                  </div>
                </div>
                {project.can_manage && !project.archived && (
                  <button
                    className="image-delete icon-button"
                    aria-label={`Excluir imagem ${image.relative_path}`}
                    title="Excluir imagem"
                    onClick={() => setDeleting(image)}
                  >
                    <Trash2 size={16} />
                  </button>
                )}
              </div>
            ))}
          </div>
          <div className="pagination">
            <span>
              {query.data?.total.toLocaleString("pt-BR")} imagens{" "}
              {selectedCount > 0 && `· ${selectedCount} selecionadas`}
            </span>
            <div>
              <Button
                variant="secondary"
                onClick={() => setPage((p) => p - 1)}
                disabled={page === 1}
              >
                <ChevronLeft size={16} />
              </Button>
              <span>
                Página {page} de{" "}
                {Math.max(1, Math.ceil((query.data?.total || 0) / 48))}
              </span>
              <Button
                variant="secondary"
                onClick={() => setPage((p) => p + 1)}
                disabled={page * 48 >= (query.data?.total || 0)}
              >
                <ChevronRight size={16} />
              </Button>
            </div>
          </div>
        </>
      ) : (
        <Empty
          icon={<Image size={30} />}
          title={
            q || status !== "all"
              ? "Nenhuma imagem neste filtro"
              : "Dê vida ao seu dataset"
          }
          description={
            q || status !== "all"
              ? "Experimente mudar a busca ou o estado das imagens."
              : "Envie uma pasta ou um ZIP do computador. As imagens ficarão salvas neste projeto, no servidor."
          }
          action={
            project.can_manage &&
            !q &&
            status === "all" && (
              <Button
                onClick={() => setUpload(true)}
                disabled={project.archived}
              >
                <Upload size={17} /> Adicionar primeiras imagens
              </Button>
            )
          }
        />
      )}{" "}
      {upload && (
        <UploadModal
          projectId={project.id}
          maxMb={me.capabilities.upload_max_mb}
          zipMaxMb={me.capabilities.zip_max_mb}
          onJobs={() => {
            setUpload(false);
            onJobs();
          }}
          onClose={() => setUpload(false)}
        />
      )}{" "}
      {predict && (
        <PredictModal
          project={project}
          me={me}
          selectedIds={[...selected]}
          onClose={() => setPredict(false)}
          onStarted={() => {
            setPredict(false);
            setSelected(new Set());
            onJobs();
          }}
        />
      )}
      {exporting && (
        <ExportModal
          projectId={project.id}
          count={project.annotated}
          onClose={() => setExporting(false)}
          onStarted={() => {
            setExporting(false);
            onJobs();
          }}
        />
      )}
      {deleting && (
        <DeleteConfirm
          name={deleting.relative_path}
          kind="Imagem"
          detail="A anotação, o TXT e as sugestões desta imagem também serão removidos."
          endpoint={`/projects/${project.id}/images/${deleting.id}`}
          onClose={() => setDeleting(null)}
          onDeleted={() => {
            setSelected((old) => {
              const next = new Set(old);
              next.delete(deleting.id);
              return next;
            });
            setDeleting(null);
            if (images.length === 1 && page > 1) setPage(page - 1);
            void client.invalidateQueries({ queryKey: ["images", project.id] });
            void client.invalidateQueries({
              queryKey: ["project", project.id],
            });
            void client.invalidateQueries({ queryKey: ["projects"] });
          }}
        />
      )}
      {deletingSelected && (
        <Modal
          title={`Excluir ${selectedCount} imagens selecionadas?`}
          onClose={() => {
            if (!bulkBusy) setDeletingSelected(false);
          }}
        >
          <p>
            As imagens selecionadas, suas anotações, TXTs e sugestões serão
            excluídos permanentemente. A seleção pode incluir imagens de outras
            páginas.
          </p>
          {bulkBusy && (
            <p aria-live="polite">
              Excluindo {bulkDone} de {selectedCount} imagens…
            </p>
          )}
          <div className="modal-actions">
            <Button
              variant="secondary"
              onClick={() => setDeletingSelected(false)}
              disabled={bulkBusy}
            >
              Cancelar
            </Button>
            <Button
              variant="danger"
              busy={bulkBusy}
              onClick={() => void deleteSelected()}
            >
              <Trash2 size={16} /> Excluir selecionadas
            </Button>
          </div>
        </Modal>
      )}
    </>
  );
}

function UploadModal({
  projectId,
  maxMb,
  zipMaxMb,
  onJobs,
  onClose,
}: {
  projectId: string;
  maxMb: number;
  zipMaxMb: number;
  onJobs: () => void;
  onClose: () => void;
}) {
  const input = useRef<HTMLInputElement>(null),
    fileInput = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>([]),
    [errors, setErrors] = useState<{ file: File; message: string }[]>([]);
  const [busy, setBusy] = useState(false),
    [done, setDone] = useState(0),
    [total, setTotal] = useState(0),
    [success, setSuccess] = useState(0);
  const [skipped, setSkipped] = useState(0);
  const [mode, setMode] = useState<"folder" | "zip">("folder");
  const [zipBusy, setZipBusy] = useState(false);
  const client = useQueryClient();
  useEffect(() => {
    if (!busy && !zipBusy) return;
    const listener = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", listener);
    return () => window.removeEventListener("beforeunload", listener);
  }, [busy, zipBusy]);
  const choose = (list: FileList | null) => {
    if (!list) return;
    const all = Array.from(list),
      valid = all.filter((f) => /\.(jpe?g|png|webp)$/i.test(f.name));
    setSkipped(all.length - valid.length);
    setFiles(valid);
    setErrors([]);
    setDone(0);
    setTotal(valid.length);
    setSuccess(0);
  };
  const send = async (list: File[]) => {
    setBusy(true);
    setDone(0);
    setTotal(list.length);
    setErrors([]);
    let cursor = 0;
    const failed: { file: File; message: string }[] = [];
    const task = async () => {
      while (cursor < list.length) {
        const file = list[cursor++];
        try {
          if (file.size > maxMb * 1024 * 1024)
            throw new Error(`Excede ${maxMb} MB.`);
          const body = new FormData();
          body.append("file", file);
          body.append("relative_path", file.webkitRelativePath || file.name);
          await api(`/projects/${projectId}/images`, { method: "POST", body });
          setSuccess((n) => n + 1);
        } catch (e) {
          failed.push({ file, message: errorMessage(e) });
        } finally {
          setDone((n) => n + 1);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(3, list.length) }, task));
    setErrors(failed);
    setBusy(false);
    setFiles([]);
    await client.invalidateQueries({ queryKey: ["images", projectId] });
    await client.invalidateQueries({ queryKey: ["project", projectId] });
    void client.invalidateQueries({ queryKey: ["projects"] });
  };
  return (
    <Modal
      title="Imagens para o seu projeto"
      description="Envie uma pasta, imagens avulsas ou um ZIP. As subpastas serão preservadas."
      onClose={() => {
        if (!busy && !zipBusy) onClose();
      }}
      wide
    >
      <div className="source-picker">
        <button
          type="button"
          className={mode === "folder" ? "selected" : ""}
          disabled={busy || zipBusy}
          onClick={() => setMode("folder")}
        >
          <FolderOpen size={21} />
          <strong>Pasta ou imagens</strong>
          <span>Selecione arquivos do computador</span>
        </button>
        <button
          type="button"
          className={mode === "zip" ? "selected" : ""}
          disabled={busy || zipBusy}
          onClick={() => setMode("zip")}
        >
          <FileArchive size={21} />
          <strong>Arquivo ZIP</strong>
          <span>Envio único e importação em segundo plano</span>
        </button>
      </div>
      {mode === "zip" ? (
        <ZipUpload
          projectId={projectId}
          maxMb={zipMaxMb}
          onBusy={setZipBusy}
          onClose={onClose}
          onJobs={onJobs}
        />
      ) : (
        <>
          <input
            ref={input}
            type="file"
            multiple
            {...{ webkitdirectory: "", directory: "" }}
            hidden
            onChange={(e) => choose(e.target.files)}
          />
          <input
            ref={fileInput}
            type="file"
            multiple
            accept="image/jpeg,image/png,image/webp"
            hidden
            onChange={(e) => choose(e.target.files)}
          />
          <div className="upload-area">
            <div className="upload-icon">
              <FolderOpen size={32} />
            </div>
            <h3>
              {busy
                ? "Enviando seu dataset…"
                : files.length
                  ? `${files.length} imagens selecionadas`
                  : "Tudo começa com uma pasta"}
            </h3>
            <p>JPEG, PNG e WebP · até {maxMb} MB por imagem</p>
            <div className="toolbar-controls">
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => input.current?.click()}
              >
                <FolderOpen size={16} /> Selecionar pasta
              </Button>
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() => fileInput.current?.click()}
              >
                Selecionar arquivos
              </Button>
            </div>
          </div>
          {skipped > 0 && (
            <p className="muted">
              {skipped} arquivos de outros formatos foram ignorados.
            </p>
          )}
          {total > 0 && (busy || done > 0) && (
            <div className="upload-progress">
              <div>
                <strong>
                  {busy ? "Enviando imagens" : "Envio finalizado"}
                </strong>
                <span>
                  {done} / {total}
                </span>
              </div>
              <Progress value={(done / total) * 100} />
              <p>
                {success} imagens disponíveis no projeto. Arquivos idênticos já
                enviados são reutilizados.
              </p>
            </div>
          )}
          {errors.length > 0 && (
            <div className="upload-errors">
              <strong>{errors.length} arquivos precisam de atenção</strong>
              {errors.map((item, i) => (
                <p key={i}>
                  <b>{item.file.webkitRelativePath || item.file.name}</b> —{" "}
                  {item.message}
                </p>
              ))}
            </div>
          )}
          <div className="modal-actions">
            <Button variant="secondary" disabled={busy} onClick={onClose}>
              {done ? "Concluir" : "Cancelar"}
            </Button>
            {errors.length > 0 ? (
              <Button
                busy={busy}
                onClick={() => void send(errors.map((x) => x.file))}
              >
                <RefreshCw size={16} /> Reenviar falhas
              </Button>
            ) : (
              files.length > 0 && (
                <Button busy={busy} onClick={() => void send(files)}>
                  <Upload size={16} /> Enviar {files.length} imagens
                </Button>
              )
            )}
          </div>
        </>
      )}
    </Modal>
  );
}

function LabelsPanel({
  project,
  labels,
}: {
  project: Project;
  labels: Label[];
}) {
  const [editing, setEditing] = useState<Label | "new" | null>(null);
  const [mode, setMode] = useState<"visual" | "code">("visual");
  const [xml, setXml] = useState("");
  const [codeError, setCodeError] = useState("");
  const [applyingCode, setApplyingCode] = useState(false);
  const toast = useToast(),
    client = useQueryClient();
  const editAsCode = () => {
    setXml(formatLabelConfig(labels.filter((label) => !label.archived)));
    setCodeError("");
    setMode("code");
  };
  const applyCode = async () => {
    setCodeError("");
    let definitions: LabelDefinition[];
    try {
      definitions = parseLabelConfig(xml);
    } catch (error) {
      setCodeError(errorMessage(error));
      return;
    }
    setApplyingCode(true);
    try {
      await api(`/projects/${project.id}/labels/config`, json("PUT", { labels: definitions }));
      await client.invalidateQueries({ queryKey: ["labels", project.id] });
      toast(`Configuração aplicada: ${definitions.length} labels ativas.`);
    } catch (error) {
      setCodeError(errorMessage(error));
    } finally {
      setApplyingCode(false);
    }
  };
  const archive = async (label: Label) => {
    try {
      await api(
        `/projects/${project.id}/labels/${label.id}`,
        json("PATCH", { archived: !label.archived }),
      );
      await client.invalidateQueries({ queryKey: ["labels", project.id] });
      toast(
        label.archived
          ? "Label restaurada."
          : "Label arquivada. Os índices YOLO foram preservados.",
      );
    } catch (e) {
      toast(errorMessage(e), true);
    }
  };
  return (
    <div className="panel">
      <div className="panel-heading">
        <div>
          <h2>O que vamos identificar?</h2>
          <p>
            As classes do seu dataset. Cada label tem uma cor e um índice YOLO
            permanente.
          </p>
        </div>
        <div className="label-mode-toggle" role="group" aria-label="Modo de configuração das labels">
          <button className={mode === "visual" ? "selected" : ""} onClick={() => setMode("visual")} type="button">Visual</button>
          <button className={mode === "code" ? "selected" : ""} onClick={editAsCode} type="button"><Code2 size={14} /> Código</button>
        </div>
        {project.can_manage && mode === "visual" && (
          <Button onClick={() => setEditing("new")} disabled={project.archived}>
            <Plus size={16} /> Nova label
          </Button>
        )}
      </div>
      {mode === "code" ? (
        <div className="label-code-editor">
          <p>Edite o XML no formato do Label Studio. Ao aplicar, as labels deste código ficam ativas; labels existentes que saírem do código serão arquivadas para preservar anotações e índices YOLO.</p>
          <textarea
            aria-label="Código XML das labels"
            spellCheck={false}
            value={xml}
            onChange={(event) => { setXml(event.target.value); setCodeError(""); }}
            disabled={!project.can_manage || project.archived || applyingCode}
          />
          {codeError && <div className="inline-error" role="alert">{codeError}</div>}
          {project.can_manage && (
            <div className="label-code-actions">
              <Button onClick={() => void applyCode()} busy={applyingCode} disabled={project.archived}>Aplicar código</Button>
            </div>
          )}
        </div>
      ) : labels.length ? (
        <div className="label-table">
          <div className="table-head">
            <span>LABEL</span>
            <span>ATALHO</span>
            <span>ÍNDICE YOLO</span>
            <span>ESTADO</span>
            <span />
          </div>
          {labels.map((label) => (
            <div className="label-row" key={label.id}>
              <span>
                <i
                  className="label-color"
                  style={{ background: label.color }}
                />
                <strong>{label.name}</strong>
              </span>
              <code>{label.hotkey?.toUpperCase() || "—"}</code>
              <code>{label.class_index}</code>
              <span className={`badge ${label.archived ? "" : "ready"}`}>
                {label.archived ? "Arquivada" : "Ativa"}
              </span>
              <div>
                {project.can_manage && (
                  <>
                    <Button
                      variant="ghost"
                      disabled={project.archived}
                      onClick={() => setEditing(label)}
                    >
                      Editar
                    </Button>
                    <button
                      className="icon-button"
                      disabled={project.archived}
                      onClick={() => void archive(label)}
                      aria-label={`${label.archived ? "Restaurar" : "Arquivar"} ${label.name}`}
                    >
                      <Archive size={16} />
                    </button>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <Empty
          icon={<Tag size={28} />}
          title="Toda boa anotação tem um nome"
          description="Crie labels como “pessoa”, “carro” ou “peça com defeito” para começar."
        />
      )}
      {editing && (
        <LabelModal
          projectId={project.id}
          label={editing === "new" ? undefined : editing}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}

type LabelDefinition = { name: string; color: string; hotkey: string | null };

function escapeXml(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function formatLabelConfig(labels: Label[]) {
  const items = labels.map((label) => `    <Label value="${escapeXml(label.name)}" background="${label.color}"${label.hotkey ? ` hotkey="${label.hotkey}"` : ""} />`).join("\n");
  return `<View>\n  <Image name="image" value="$image"/>\n  <RectangleLabels name="label" toName="image">\n${items}\n  </RectangleLabels>\n</View>`;
}

function parseLabelConfig(source: string): LabelDefinition[] {
  const document = new DOMParser().parseFromString(source, "application/xml");
  if (document.getElementsByTagName("parsererror").length || document.documentElement.tagName !== "View") {
    throw new Error("XML inválido. Use uma configuração iniciada por <View> e encerrada por </View>.");
  }
  const controls = Array.from(document.getElementsByTagName("RectangleLabels"));
  if (controls.length !== 1) throw new Error("O código precisa conter exatamente um bloco <RectangleLabels>.");
  const labels = Array.from(controls[0].children)
    .filter((element) => element.tagName === "Label")
    .map((element): LabelDefinition => {
      const name = element.getAttribute("value")?.trim() || "";
      const color = element.getAttribute("background") || "#6d66dc";
      const hotkey = element.getAttribute("hotkey")?.trim().toLowerCase() || null;
      if (!name) throw new Error("Cada <Label> precisa de um atributo value com nome.");
      if (name.length > 100) throw new Error(`O nome "${name.slice(0, 24)}…" excede 100 caracteres.`);
      if (!/^#[\da-f]{6}$/i.test(color)) throw new Error(`A cor da label "${name}" deve estar no formato #RRGGBB.`);
      if (hotkey && !/^[a-z0-9]$/.test(hotkey)) throw new Error(`O atalho da label "${name}" deve ser uma letra ou número.`);
      return { name, color, hotkey };
    });
  if (labels.length > 300) throw new Error("O limite é de 300 labels por projeto.");
  if (new Set(labels.map((label) => label.name.toLocaleLowerCase())).size !== labels.length) {
    throw new Error("O código contém nomes de labels repetidos.");
  }
  if (new Set(labels.flatMap((label) => label.hotkey ? [label.hotkey] : [])).size !== labels.filter((label) => label.hotkey).length) {
    throw new Error("O código contém teclas de atalho repetidas.");
  }
  return labels;
}

function LabelModal({
  projectId,
  label,
  onClose,
}: {
  projectId: string;
  label?: Label;
  onClose: () => void;
}) {
  const [name, setName] = useState(label?.name || ""),
    [color, setColor] = useState(label?.color || "#6d66dc"),
    [hotkey, setHotkey] = useState(label?.hotkey || ""),
    [busy, setBusy] = useState(false);
  const client = useQueryClient(),
    toast = useToast();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api(
        `/projects/${projectId}/labels${label ? `/${label.id}` : ""}`,
        json(label ? "PATCH" : "POST", { name, color, hotkey: hotkey || null }),
      );
      await client.invalidateQueries({ queryKey: ["labels", projectId] });
      toast(label ? "Label atualizada." : "Label criada.");
      onClose();
    } catch (e) {
      toast(errorMessage(e), true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={label ? "Editar label" : "Uma nova label"}
      description="Um nome claro ajuda sua equipe a anotar com consistência."
      onClose={onClose}
    >
      <form onSubmit={submit}>
        <label>
          Nome
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            maxLength={100}
            placeholder="Ex.: pessoa"
          />
        </label>
        <label>
          Tecla de atalho
          <input
            aria-label="Tecla de atalho"
            value={hotkey}
            onChange={(event) =>
              setHotkey(
                event.target.value
                  .slice(-1)
                  .replace(/[^a-z0-9]/i, "")
                  .toLowerCase(),
              )
            }
            maxLength={1}
            placeholder="Opcional, de A a Z ou 0 a 9"
          />
          <small>
            Pressione esta tecla no editor para escolher a label das próximas
            caixas.
          </small>
        </label>
        <label>
          Cor da caixa
          <div className="color-picker">
            <input
              type="color"
              value={color}
              onChange={(e) => setColor(e.target.value)}
            />
            <code>{color}</code>
            {["#6d66dc", "#28a688", "#e5a13c", "#e66f67", "#4a9de0"].map(
              (c) => (
                <button
                  key={c}
                  type="button"
                  aria-label={`Usar cor ${c}`}
                  style={{ background: c }}
                  onClick={() => setColor(c)}
                />
              ),
            )}
          </div>
        </label>
        <div className="modal-actions">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button busy={busy} disabled={!name.trim()}>
            {label ? "Salvar alterações" : "Criar label"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export function PredictModal({
  project,
  me,
  selectedIds = [],
  onClose,
  onStarted,
}: {
  project: Project;
  me: Me;
  selectedIds?: string[];
  onClose: () => void;
  onStarted: () => void;
}) {
  const [source, setSource] = useState<"local" | "openai" | "gemini" | "claude">("local"),
    [scope, setScope] = useState(selectedIds.length ? "selected" : "pending");
  const [modelId, setModelId] = useState(""),
    [prompt, setPrompt] = useState(project.prompt),
    [confidence, setConfidence] = useState(0.25),
    [iou, setIou] = useState(0.45),
    [imgsz, setImgsz] = useState(640),
    [busy, setBusy] = useState(false);
  const bindings = useQuery({
    queryKey: ["bindings", project.id],
    queryFn: () => api<Binding[]>(`/projects/${project.id}/models`),
  });
  const client = useQueryClient(),
    toast = useToast();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api(
        `/projects/${project.id}/predictions`,
        json("POST", {
          source,
          scope,
          image_ids: scope === "selected" ? selectedIds : [],
          model_id: modelId || bindings.data?.[0]?.model.id || null,
          prompt,
          confidence,
          iou,
          imgsz,
        }),
      );
      void client.invalidateQueries({ queryKey: ["jobs", project.id] });
      toast("Pré-anotação na fila. As sugestões aparecerão nas imagens.");
      onStarted();
    } catch (e) {
      toast(errorMessage(e), true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Um primeiro olhar com IA"
      description="Gere sugestões de caixas para sua equipe revisar no editor."
      onClose={onClose}
      wide
    >
      <form onSubmit={submit}>
        <div className="source-picker">
          <button
            type="button"
            className={source === "local" ? "selected" : ""}
            onClick={() => setSource("local")}
          >
            <Cpu size={21} />
            <strong>Modelo local</strong>
            <span>YOLO · PyTorch / ONNX · CPU</span>
          </button>
          {([
            ["openai", "OpenAI / ChatGPT", "Responses API"],
            ["gemini", "Google Gemini", "Gemini API"],
            ["claude", "Anthropic Claude", "Messages API"],
          ] as const).map(([provider, name, apiName]) => (
            <button
              key={provider}
              type="button"
              className={source === provider ? "selected" : ""}
              onClick={() => setSource(provider)}
            >
              <Sparkles size={21} />
              <strong>{name}</strong>
              <span>{apiName} · {me.capabilities[provider] ? "Configurada" : "Não configurada"}</span>
            </button>
          ))}
        </div>
        <label>
          Quais imagens?
          <select value={scope} onChange={(e) => setScope(e.target.value)}>
            {selectedIds.length > 0 && (
              <option value="selected">
                Seleção atual ({selectedIds.length} imagens)
              </option>
            )}
            <option value="pending">Todas as imagens pendentes</option>
            <option value="all">Todas as imagens do projeto</option>
          </select>
        </label>
        {source === "local" ? (
          <>
            {bindings.isPending ? (
              <Loading />
            ) : bindings.error ? (
              <ErrorState error={bindings.error} />
            ) : bindings.data?.length ? (
              <>
                <label>
                  Modelo
                  <select
                    value={modelId || bindings.data[0].model.id}
                    onChange={(e) => setModelId(e.target.value)}
                  >
                    {bindings.data.map((binding) => (
                      <option key={binding.model.id} value={binding.model.id}>
                        {binding.model.name}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="form-columns">
                  <label>
                    Confiança
                    <input
                      type="number"
                      min={0.01}
                      max={1}
                      step={0.01}
                      value={confidence}
                      onChange={(e) => setConfidence(+e.target.value)}
                    />
                  </label>
                  <label>
                    IoU
                    <input
                      type="number"
                      min={0.01}
                      max={1}
                      step={0.01}
                      value={iou}
                      onChange={(e) => setIou(+e.target.value)}
                    />
                  </label>
                  <label>
                    Entrada
                    <input
                      type="number"
                      min={32}
                      max={2048}
                      step={32}
                      value={imgsz}
                      onChange={(e) => setImgsz(+e.target.value)}
                    />
                  </label>
                </div>
              </>
            ) : (
              <div className="info-banner">
                <Cpu size={20} />
                <p>
                  Vincule um modelo e mapeie suas classes na aba{" "}
                  <Link
                    to={`/projects/${project.id}?tab=models`}
                    onClick={onClose}
                  >
                    Modelos do projeto
                  </Link>
                  .
                </p>
              </div>
            )}
          </>
        ) : (
          <>
            {!me.capabilities[source] && (
              <div className="inline-error">
                O administrador precisa configurar a chave e o modelo deste provedor na página IAs.
              </div>
            )}
            <label>
              Seu prompt
              <textarea
                rows={5}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                maxLength={12000}
                placeholder="Identifique todas as pessoas na imagem. Desenhe uma caixa justa ao redor de cada pessoa, incluindo o corpo inteiro quando visível."
                required
              />
            </label>
            <div className="info-banner">
              <Sparkles size={18} />
              <p>
                As imagens serão enviadas ao provedor selecionado, com cobrança separada da assinatura do serviço. As coordenadas precisam de revisão humana.
              </p>
            </div>
          </>
        )}
        <div className="modal-note">
          <Check size={16} />
          <span>
            Sugestões ficam separadas. Nenhum TXT é gerado até você salvar a
            imagem.
          </span>
        </div>
        <div className="modal-actions">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button
            busy={busy}
            disabled={
              source !== "local"
                ? !me.capabilities[source] || !prompt.trim()
                : !bindings.data?.length
            }
          >
            <Sparkles size={16} /> Gerar sugestões
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function aiProviderName(source: unknown) {
  return source === "gemini" ? "Gemini" : source === "claude" ? "Claude" : "OpenAI";
}

function ExportModal({
  projectId,
  count,
  onClose,
  onStarted,
}: {
  projectId: string;
  count: number;
  onClose: () => void;
  onStarted: () => void;
}) {
  const [train, setTrain] = useState(80),
    [busy, setBusy] = useState(false);
  const toast = useToast(),
    client = useQueryClient();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api(
        `/projects/${projectId}/exports`,
        json("POST", { train_ratio: train / 100, seed: 42 }),
      );
      void client.invalidateQueries({ queryKey: ["jobs", projectId] });
      toast("Preparando seu dataset YOLO.");
      onStarted();
    } catch (e) {
      toast(errorMessage(e), true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Pronto para o próximo modelo"
      description="Exporte apenas imagens revisadas e suas anotações confirmadas."
      onClose={onClose}
    >
      <form onSubmit={submit}>
        <div className="export-summary">
          <Layers3 size={25} />
          <div>
            <strong>{count} imagens confirmadas</strong>
            <span>Imagens + labels TXT + data.yaml</span>
          </div>
          <span className="badge ready">YOLO</span>
        </div>
        <label>
          Divisão do dataset
          <input
            type="range"
            min={10}
            max={90}
            value={train}
            onChange={(e) => setTrain(+e.target.value)}
          />
        </label>
        <div className="split-values">
          <span>
            <b>{train}%</b> treino
          </span>
          <span>
            <b>{100 - train}%</b> validação
          </span>
        </div>
        <div className="info-banner">
          <Check size={18} />
          <p>
            Divisão reproduzível com seed 42. Imagens negativas confirmadas são
            incluídas; sugestões e imagens pendentes ficam de fora.
          </p>
        </div>
        <div className="modal-actions">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button busy={busy}>
            <Download size={16} /> Preparar ZIP
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function ModelSettings({
  project,
  labels,
}: {
  project: Project;
  labels: Label[];
}) {
  const models = useQuery({
    queryKey: ["models"],
    queryFn: () => api<DetectionModel[]>("/models"),
  });
  const bindings = useQuery({
    queryKey: ["bindings", project.id],
    queryFn: () => api<Binding[]>(`/projects/${project.id}/models`),
  });
  const [modelId, setModelId] = useState(""),
    [mapping, setMapping] = useState<Record<string, string>>({}),
    [busy, setBusy] = useState(false);
  const toast = useToast(),
    client = useQueryClient();
  const model = models.data?.find((x) => x.id === modelId);
  const selectModel = (id: string) => {
    setModelId(id);
    setMapping(bindings.data?.find((b) => b.model.id === id)?.mapping || {});
  };
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api(
        `/projects/${project.id}/models`,
        json("PUT", {
          model_id: modelId,
          mapping: Object.fromEntries(
            Object.entries(mapping).filter(([, v]) => v),
          ),
        }),
      );
      await client.invalidateQueries({ queryKey: ["bindings", project.id] });
      toast("Modelo vinculado ao projeto.");
      setModelId("");
    } catch (e) {
      toast(errorMessage(e), true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="panel">
      <div className="panel-heading">
        <div>
          <h2>Seus modelos, neste projeto</h2>
          <p>
            Conecte um detector e indique como suas classes correspondem às
            labels.
          </p>
        </div>
        <Link className="button secondary" to="/models">
          <Cpu size={16} /> Biblioteca de modelos
        </Link>
      </div>
      {models.isPending || bindings.isPending ? (
        <Loading />
      ) : models.error || bindings.error ? (
        <ErrorState error={(models.error || bindings.error)!} />
      ) : (
        <>
          {bindings.data?.length ? (
            <div className="binding-list">
              {bindings.data.map((b) => (
                <div className="binding-card" key={b.model.id}>
                  <div className="model-file-icon">
                    <Cpu size={24} />
                  </div>
                  <div>
                    <strong>{b.model.name}</strong>
                    <span>
                      {Object.keys(b.mapping).length} classes mapeadas · CPU
                    </span>
                  </div>
                  <Badge status="ready" />
                  {project.can_manage && (
                    <Button
                      variant="ghost"
                      disabled={project.archived}
                      onClick={() => selectModel(b.model.id)}
                    >
                      Editar mapeamento
                    </Button>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <div className="inline-empty">
              Nenhum modelo vinculado. Adicione um modelo da biblioteca abaixo.
            </div>
          )}
          {project.can_manage && (
            <form onSubmit={save} className="mapping-form">
              <label>
                Modelo da biblioteca
                <select
                  value={modelId}
                  onChange={(e) => selectModel(e.target.value)}
                  disabled={project.archived}
                >
                  <option value="">Selecionar modelo…</option>
                  {models.data
                    ?.filter((m) => m.status === "ready")
                    .map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                </select>
              </label>
              {model && (
                <>
                  <div className="mapping-head">
                    <span>CLASSE DO MODELO</span>
                    <span>LABEL DO PROJETO</span>
                  </div>
                  {Object.entries(model.classes).map(([key, value]) => (
                    <div className="mapping-row" key={key}>
                      <span>
                        <code>{key}</code> {value}
                      </span>
                      <ArrowRight size={16} />
                      <select
                        aria-label={`Mapear ${value}`}
                        value={mapping[key] || ""}
                        onChange={(e) =>
                          setMapping((old) => ({
                            ...old,
                            [key]: e.target.value,
                          }))
                        }
                      >
                        <option value="">Ignorar esta classe</option>
                        {labels
                          .filter((l) => !l.archived)
                          .map((l) => (
                            <option key={l.id} value={l.id}>
                              {l.name}
                            </option>
                          ))}
                      </select>
                    </div>
                  ))}
                  <div className="modal-actions">
                    <Button
                      busy={busy}
                      disabled={
                        !Object.values(mapping).some(Boolean) ||
                        project.archived
                      }
                    >
                      Salvar vínculo
                    </Button>
                  </div>
                </>
              )}
            </form>
          )}
        </>
      )}
    </div>
  );
}

export function JobsPanel({
  projectId,
  canManage = false,
}: {
  projectId: string;
  canManage?: boolean;
}) {
  const query = useQuery({
    queryKey: ["jobs", projectId],
    queryFn: () => api<Job[]>(`/projects/${projectId}/jobs`),
    refetchInterval: 3000,
  });
  const [detail, setDetail] = useState<string | null>(null),
    [working, setWorking] = useState("");
  const client = useQueryClient(),
    toast = useToast();
  const action = async (id: string, kind: string) => {
    setWorking(id);
    try {
      await api(`/jobs/${id}/${kind}`, json("POST"));
      await client.invalidateQueries({ queryKey: ["jobs", projectId] });
      toast(
        kind === "cancel"
          ? "Cancelamento solicitado. A imagem em processamento será concluída."
          : "Falhas enviadas para uma nova execução.",
      );
    } catch (e) {
      toast(errorMessage(e), true);
    } finally {
      setWorking("");
    }
  };
  return (
    <div className="panel">
      <div className="panel-heading">
        <div>
          <h2>O trabalho em movimento</h2>
          <p>
            Acompanhe importações, pré-anotações e exportações. Você pode
            continuar anotando enquanto processamos.
          </p>
        </div>
        <Button variant="ghost" onClick={() => void query.refetch()}>
          <RefreshCw size={15} /> Atualizar
        </Button>
      </div>
      {query.isPending ? (
        <Loading />
      ) : query.error ? (
        <ErrorState error={query.error} />
      ) : query.data?.length ? (
        <div className="job-list">
          {query.data.map((job) => (
            <div className="job-card" key={job.id}>
              <div className="job-icon">
                {job.kind === "export" ? (
                  <Download size={22} />
                ) : job.kind === "import" ? (
                  <FileArchive size={22} />
                ) : job.config.source !== "local" ? (
                  <Sparkles size={22} />
                ) : (
                  <Cpu size={22} />
                )}
              </div>
              <div className="job-main">
                <div>
                  <strong>
                    {job.kind === "export"
                      ? "Exportação YOLO"
                      : job.kind === "import"
                        ? "Importação de imagens ZIP"
                        : job.config.source !== "local"
                          ? `Pré-anotação com ${aiProviderName(job.config.source)}`
                          : "Pré-anotação com modelo local"}
                  </strong>
                  <Badge status={job.status} />
                </div>
                <span>
                  {date(job.created_at)} · {job.completed + job.failed} /{" "}
                  {job.total}{" "}
                  {job.kind === "import"
                    ? "arquivos processados"
                    : "imagens processadas"}{" "}
                  {job.failed > 0 && (
                    <b className="text-error">· {job.failed} falhas</b>
                  )}
                </span>
                <Progress
                  value={
                    job.total
                      ? ((job.completed + job.failed) / job.total) * 100
                      : 0
                  }
                />
                {job.kind === "import" && <ImportSummary job={job} />}
                {job.error && <p className="text-error">{job.error}</p>}
              </div>
              <div className="job-actions">
                <Button variant="ghost" onClick={() => setDetail(job.id)}>
                  Detalhes
                </Button>
                {["queued", "running"].includes(job.status) ? (
                  (job.kind !== "import" || canManage) && (
                    <Button
                      variant="secondary"
                      busy={working === job.id}
                      disabled={job.cancel_requested}
                      onClick={() => void action(job.id, "cancel")}
                    >
                      {job.cancel_requested ? "Cancelando…" : "Cancelar"}
                    </Button>
                  )
                ) : job.kind === "import" ? (
                  <a
                    className="button secondary"
                    href={`/api/v1/jobs/${job.id}/report`}
                  >
                    <Download size={15} /> Relatório CSV
                  </a>
                ) : job.kind === "export" && job.status === "completed" ? (
                  <a
                    className="button primary"
                    href={`/api/v1/jobs/${job.id}/download`}
                  >
                    <Download size={15} /> Baixar ZIP
                  </a>
                ) : job.kind === "prediction" &&
                  (job.failed > 0 || job.status === "cancelled") ? (
                  <Button
                    variant="secondary"
                    busy={working === job.id}
                    onClick={() => void action(job.id, "retry")}
                  >
                    <RefreshCw size={15} /> Repetir pendências
                  </Button>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <Empty
          icon={<Play size={28} />}
          title="Nenhuma execução por aqui"
          description="Gere sugestões de anotação ou exporte seu dataset para acompanhar o progresso aqui."
        />
      )}
      {detail && <JobDetails jobId={detail} onClose={() => setDetail(null)} />}
    </div>
  );
}

function JobDetails({
  jobId,
  onClose,
}: {
  jobId: string;
  onClose: () => void;
}) {
  const query = useQuery({
    queryKey: ["job", jobId],
    queryFn: () => api<Job>(`/jobs/${jobId}`),
    refetchInterval: 3000,
  });
  return (
    <Modal title="Detalhes da execução" onClose={onClose} wide>
      {query.isPending ? (
        <Loading />
      ) : query.error ? (
        <ErrorState error={query.error} />
      ) : (
        query.data && (
          <>
            <div className="detail-grid">
              <div>
                <span>Estado</span>
                <Badge status={query.data.status} />
              </div>
              <div>
                <span>
                  {query.data.kind === "import"
                    ? "Arquivos processados"
                    : "Concluídas"}
                </span>
                <strong>
                  {query.data.kind === "import"
                    ? query.data.completed + query.data.failed
                    : query.data.completed}{" "}
                  / {query.data.total}
                </strong>
              </div>
              <div>
                <span>Falhas</span>
                <strong>{query.data.failed}</strong>
              </div>
            </div>
            {query.data.kind === "import" && (
              <>
                <ImportSummary job={query.data} />
                <p className="muted">
                  Imagens existentes nunca são sobrescritas. Reenvie o ZIP para
                  continuar uma importação interrompida; imagens idênticas serão
                  reutilizadas.
                </p>
                <a
                  className="button secondary import-report"
                  href={`/api/v1/jobs/${query.data.id}/report`}
                >
                  <Download size={15} /> Baixar relatório CSV
                </a>
              </>
            )}
            {query.data.error && (
              <p className="inline-error">{query.data.error}</p>
            )}
            {query.data.errors?.map((item, index) => (
              <div className="job-error" key={item.image_id || index}>
                <strong>{item.path}</strong>
                <p>{item.error}</p>
              </div>
            ))}
            <details>
              <summary>Parâmetros desta execução</summary>
              <pre>{JSON.stringify(query.data.config, null, 2)}</pre>
            </details>
          </>
        )
      )}
    </Modal>
  );
}

function ProjectSettings({ project }: { project: Project }) {
  const [name, setName] = useState(project.name),
    [description, setDescription] = useState(project.description),
    [prompt, setPrompt] = useState(project.prompt),
    [email, setEmail] = useState(""),
    [busy, setBusy] = useState(false),
    [deletingProject, setDeletingProject] = useState(false);
  const members = useQuery({
    queryKey: ["members", project.id],
    queryFn: () =>
      api<(User & { owner: boolean })[]>(`/projects/${project.id}/members`),
  });
  const client = useQueryClient(),
    toast = useToast();
  const navigate = useNavigate();
  const refresh = async () => {
    await client.invalidateQueries({ queryKey: ["project", project.id] });
    void client.invalidateQueries({ queryKey: ["projects"] });
  };
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api(
        `/projects/${project.id}`,
        json("PATCH", { name, description, prompt }),
      );
      await refresh();
      toast("Configurações salvas.");
    } catch (e) {
      toast(errorMessage(e), true);
    } finally {
      setBusy(false);
    }
  };
  const memberAction = async (id?: string) => {
    try {
      await api(
        `/projects/${project.id}/members${id ? `/${id}` : ""}`,
        json(id ? "DELETE" : "POST", id ? undefined : { email }),
      );
      setEmail("");
      await client.invalidateQueries({ queryKey: ["members", project.id] });
      toast(id ? "Membro removido." : "Membro adicionado.");
    } catch (e) {
      toast(errorMessage(e), true);
    }
  };
  const archive = async () => {
    if (
      !window.confirm(
        project.archived
          ? "Restaurar este projeto?"
          : "Arquivar o projeto? Os dados serão preservados e a edição ficará bloqueada.",
      )
    )
      return;
    try {
      await api(
        `/projects/${project.id}`,
        json("PATCH", { archived: !project.archived }),
      );
      await refresh();
      toast(project.archived ? "Projeto restaurado." : "Projeto arquivado.");
    } catch (e) {
      toast(errorMessage(e), true);
    }
  };
  return (
    <div className="settings-grid">
      <div className="panel">
        <div className="panel-heading">
          <div>
            <h2>Sobre o projeto</h2>
            <p>Contexto para sua equipe e para a IA.</p>
          </div>
        </div>
        <form onSubmit={save}>
          <label>
            Nome
            <input
              value={name}
              required
              maxLength={120}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label>
            Descrição
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={3}
              maxLength={5000}
            />
          </label>
          <label>
            Prompt padrão para IA
            <textarea
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              rows={5}
              maxLength={12000}
              placeholder="Descreva como os objetos devem ser anotados…"
            />
          </label>
          <div className="modal-actions">
            <Button busy={busy}>Salvar configurações</Button>
          </div>
        </form>
      </div>
      <div>
        <div className="panel">
          <div className="panel-heading">
            <div>
              <h2>
                <Users size={19} /> Membros do projeto
              </h2>
              <p>Apenas pessoas autorizadas têm acesso.</p>
            </div>
          </div>
          {members.error && <ErrorState error={members.error} />}
          <div className="members-list">
            {members.data?.map((member) => (
              <div key={member.id}>
                <span className="avatar">{member.name[0].toUpperCase()}</span>
                <span>
                  <strong>{member.name}</strong>
                  <small>{member.email}</small>
                </span>
                {member.owner ? (
                  <span className="badge ready">Responsável</span>
                ) : (
                  <button
                    className="icon-button"
                    disabled={project.archived}
                    aria-label={`Remover ${member.name}`}
                    onClick={() => void memberAction(member.id)}
                  >
                    <Trash2 size={16} />
                  </button>
                )}
              </div>
            ))}
          </div>
          <form
            className="add-member"
            onSubmit={(e) => {
              e.preventDefault();
              void memberAction();
            }}
          >
            <input
              aria-label="E-mail do novo membro"
              type="email"
              placeholder="E-mail de uma conta existente"
              value={email}
              required
              onChange={(e) => setEmail(e.target.value)}
              disabled={project.archived}
            />
            <Button variant="secondary" disabled={project.archived}>
              <Plus size={16} />
            </Button>
          </form>
        </div>
        <div className="panel archive-panel">
          <Archive size={24} />
          <h3>{project.archived ? "Restaurar projeto" : "Arquivar projeto"}</h3>
          <p>As imagens, anotações e sugestões serão preservadas.</p>
          <Button variant="secondary" onClick={() => void archive()}>
            {project.archived ? "Restaurar projeto" : "Arquivar projeto"}
          </Button>
        </div>
        {project.archived && (
          <div className="panel archive-panel delete-project-panel">
            <Trash2 size={24} />
            <h3>Excluir projeto permanentemente</h3>
            <p>Remove imagens, anotações, labels e execuções deste projeto.</p>
            <Button variant="danger" onClick={() => setDeletingProject(true)}>
              Excluir projeto
            </Button>
          </div>
        )}
      </div>
      {deletingProject && (
        <DeleteConfirm
          name={project.name}
          kind="Projeto"
          detail="Todas as imagens, anotações, labels e execuções serão removidas. Esta ação não pode ser desfeita."
          endpoint={`/projects/${project.id}`}
          requireName
          onClose={() => setDeletingProject(false)}
          onDeleted={() => {
            setDeletingProject(false);
            client.removeQueries({ queryKey: ["project", project.id] });
            void client.invalidateQueries({ queryKey: ["projects"] });
            navigate("/");
          }}
        />
      )}
    </div>
  );
}
