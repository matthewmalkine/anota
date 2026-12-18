import { useState } from "react";
import type { FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router-dom";
import {
  ArrowDownWideNarrow,
  ArrowRight,
  CheckCheck,
  Folder,
  FolderKanban,
  Image,
  Layers3,
  Plus,
  Search,
  Sparkles,
} from "lucide-react";
import { api, errorMessage, json } from "./api";
import type { Project } from "./types";
import {
  Button,
  date,
  Empty,
  ErrorState,
  Loading,
  Modal,
  Progress,
  useToast,
} from "./ui";

export function Dashboard() {
  const query = useQuery({
    queryKey: ["projects"],
    queryFn: () => api<Project[]>("/projects"),
  });
  const [create, setCreate] = useState(false);
  const [search, setSearch] = useState("");
  const [archived, setArchived] = useState(false);
  const [sort, setSort] = useState("recent");
  const projects = query.data || [];
  const active = projects.filter((x) => !x.archived);
  const total = active.reduce((n, p) => n + p.total, 0),
    annotated = active.reduce((n, p) => n + p.annotated, 0);
  const shown = projects
    .filter(
      (p) =>
        p.archived === archived &&
        p.name.toLowerCase().includes(search.toLowerCase()),
    )
    .sort((a, b) =>
      sort === "name"
        ? a.name.localeCompare(b.name)
        : b.created_at - a.created_at,
    );
  return (
    <>
      <div className="page-heading">
        <div>
          <span className="eyebrow">SEU WORKSPACE, EM FOCO</span>
          <h1>
            Projetos
            <span aria-hidden="true" className="title-dot">
              .
            </span>
          </h1>
          <p>De imagens a datasets prontos para o próximo passo.</p>
        </div>
        <Button onClick={() => setCreate(true)}>
          <Plus size={18} /> Novo projeto
        </Button>
      </div>
      <div className="stat-grid">
        <Stat
          title="Projetos ativos"
          value={active.length}
          icon={<FolderKanban size={20} />}
          detail="Espaços para suas ideias"
        />
        <Stat
          title="Imagens no workspace"
          value={total}
          icon={<Image size={20} />}
          detail="Organizadas, prontas para anotar"
        />
        <Stat
          title="Imagens anotadas"
          value={annotated}
          icon={<CheckCheck size={20} />}
          detail={
            total
              ? `${Math.round((annotated / total) * 100)}% do seu dataset revisado`
              : "Cada anotação faz a diferença"
          }
        />
        <Stat
          title="Com sugestões de IA"
          value={active.reduce((n, p) => n + p.suggested, 0)}
          icon={<Sparkles size={20} />}
          detail="Aguardando seu olhar"
          accent
        />
      </div>
      <div className="section-toolbar">
        <div className="tabs">
          <button
            className={!archived ? "selected" : ""}
            onClick={() => setArchived(false)}
          >
            Todos os projetos <span>{active.length}</span>
          </button>
          <button
            className={archived ? "selected" : ""}
            onClick={() => setArchived(true)}
          >
            Arquivados <span>{projects.filter((x) => x.archived).length}</span>
          </button>
        </div>
        <div className="toolbar-controls">
          <div className="search-box">
            <Search size={16} />
            <input
              aria-label="Buscar projetos"
              placeholder="Buscar projeto…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <kbd>⌕</kbd>
          </div>
          <label className="sort-control">
            <ArrowDownWideNarrow size={16} />
            <select
              aria-label="Ordenar projetos"
              value={sort}
              onChange={(e) => setSort(e.target.value)}
            >
              <option value="recent">Mais recentes</option>
              <option value="name">Nome A–Z</option>
            </select>
          </label>
        </div>
      </div>
      {query.isPending ? (
        <Loading />
      ) : query.error ? (
        <ErrorState error={query.error} retry={() => void query.refetch()} />
      ) : shown.length ? (
        <div className="project-grid">
          {shown.map((project, i) => (
            <Link
              to={`/projects/${project.id}`}
              className="project-card"
              key={project.id}
            >
              <div className={`project-cover cover-${i % 4}`}>
                <div className="cover-grid" />
                <div className="cover-frame">
                  <FolderKanban size={36} strokeWidth={1.25} />
                  <span>{project.name.slice(0, 2).toUpperCase()}</span>
                </div>
                <span className="project-cover-tag">
                  <Layers3 size={12} /> Object detection
                </span>
                <span className="project-open">
                  <ArrowRight size={19} />
                </span>
              </div>
              <div className="project-card-content">
                <div className="project-card-title">
                  <h3>{project.name}</h3>
                  <span
                    className={`project-state ${project.archived ? "archived" : ""}`}
                  >
                    <span />
                    {project.archived ? "Arquivado" : "Ativo"}
                  </span>
                </div>
                <p>{project.description || "Um novo olhar para seus dados."}</p>
                <div className="project-numbers">
                  <span>
                    <Image size={14} />
                    {project.total.toLocaleString("pt-BR")} imagens
                  </span>
                  <span>
                    <CheckCheck size={14} />
                    {project.annotated} anotadas
                  </span>
                </div>
                <div className="project-progress-label">
                  <span>Progresso da anotação</span>
                  <strong>
                    {project.total
                      ? Math.round((project.annotated / project.total) * 100)
                      : 0}
                    %
                  </strong>
                </div>
                <Progress
                  value={
                    project.total
                      ? (project.annotated / project.total) * 100
                      : 0
                  }
                />
                <div className="project-card-foot">
                  <span>
                    <span className="tiny-avatar">
                      {project.name[0].toUpperCase()}
                    </span>{" "}
                    {project.can_manage ? "Você gerencia" : "Membro do projeto"}
                  </span>
                  <time>{date(project.created_at)}</time>
                </div>
              </div>
            </Link>
          ))}
          <button className="new-project-card" onClick={() => setCreate(true)}>
            <span>
              <Plus size={25} />
            </span>
            <strong>Uma nova perspectiva</strong>
            <p>
              Crie um projeto e comece
              <br />a transformar suas imagens.
            </p>
            <b>
              Criar projeto <ArrowRight size={14} />
            </b>
          </button>
        </div>
      ) : (
        <Empty
          icon={<Folder size={30} />}
          title={
            search
              ? "Nenhum projeto encontrado"
              : archived
                ? "Nenhum projeto arquivado"
                : "Seu próximo dataset começa aqui"
          }
          description={
            search
              ? "Tente buscar por outro nome."
              : "Crie um projeto, defina suas labels e envie sua primeira pasta de imagens."
          }
          action={
            !archived &&
            !search && (
              <Button onClick={() => setCreate(true)}>
                <Plus size={17} /> Criar primeiro projeto
              </Button>
            )
          }
        />
      )}
      <div className="workspace-tip">
        <div className="tip-icon">
          <Sparkles size={21} />
        </div>
        <div>
          <strong>Menos repetição. Mais precisão.</strong>
          <p>
            Use seus modelos YOLO ou escolha OpenAI, Gemini ou Claude para gerar sugestões.
            Você revisa e decide o que salvar.
          </p>
        </div>
        <span className="tip-tag">ASSISTIDO POR IA</span>
      </div>
      {create && <CreateProject onClose={() => setCreate(false)} />}
    </>
  );
}

function Stat({
  title,
  value,
  icon,
  detail,
  accent = false,
}: {
  title: string;
  value: number;
  icon: React.ReactNode;
  detail: string;
  accent?: boolean;
}) {
  return (
    <div className={`stat-card ${accent ? "accent" : ""}`}>
      <div className="stat-top">
        <span>{title}</span>
        <span className="stat-icon">{icon}</span>
      </div>
      <strong>{value.toLocaleString("pt-BR")}</strong>
      <small>{detail}</small>
    </div>
  );
}

function CreateProject({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState(""),
    [description, setDescription] = useState(""),
    [busy, setBusy] = useState(false);
  const client = useQueryClient(),
    navigate = useNavigate(),
    toast = useToast();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const project = await api<Project>(
        "/projects",
        json("POST", { name, description }),
      );
      await client.invalidateQueries({ queryKey: ["projects"] });
      toast("Projeto criado. Vamos preparar seu dataset.");
      navigate(`/projects/${project.id}`);
    } catch (err) {
      toast(errorMessage(err), true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Um novo projeto"
      description="Dê um nome ao próximo passo do seu modelo."
      onClose={onClose}
    >
      <form onSubmit={submit}>
        <label>
          Nome do projeto
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            maxLength={120}
            placeholder="Ex.: Detecção de peças"
          />
        </label>
        <label>
          Descrição <span className="optional">opcional</span>
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            maxLength={5000}
            placeholder="O que sua equipe vai identificar nas imagens?"
            rows={3}
          />
        </label>
        <div className="info-banner">
          <Layers3 size={18} />
          <p>
            Projeto de detecção de objetos com caixas retangulares e exportação
            no formato YOLO.
          </p>
        </div>
        <div className="modal-actions">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" busy={busy} disabled={!name.trim()}>
            Criar projeto <ArrowRight size={16} />
          </Button>
        </div>
      </form>
    </Modal>
  );
}
