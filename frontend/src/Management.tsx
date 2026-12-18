import { useRef, useState } from "react";
import type { FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Cpu,
  FileBox,
  KeyRound,
  Plus,
  Shield,
  Trash2,
  Upload,
  UserPlus,
  Users,
} from "lucide-react";
import { api, errorMessage, json } from "./api";
import { DeleteConfirm } from "./DeleteConfirm";
import type { DetectionModel, Me, User } from "./types";
import {
  Badge,
  Button,
  Empty,
  ErrorState,
  Loading,
  Modal,
  useToast,
} from "./ui";

export function ModelsPage({ me }: { me: Me }) {
  const query = useQuery({
    queryKey: ["models"],
    queryFn: () => api<DetectionModel[]>("/models"),
    refetchInterval: 5000,
  });
  const [upload, setUpload] = useState(false);
  const [deleting, setDeleting] = useState<DetectionModel | null>(null);
  const client = useQueryClient();
  return (
    <>
      <div className="page-heading">
        <div>
          <span className="eyebrow">INTELIGÊNCIA NO SEU WORKSPACE</span>
          <h1>
            Modelos
            <span aria-hidden="true" className="title-dot">
              .
            </span>
          </h1>
          <p>Seus detectores, prontos para dar o primeiro passo na anotação.</p>
        </div>
        {me.user.is_admin && (
          <Button onClick={() => setUpload(true)}>
            <Plus size={17} /> Adicionar modelo
          </Button>
        )}
      </div>
      <div className="info-banner">
        <Cpu size={20} />
        <p>
          Detectores Ultralytics <b>.pt</b> e seus exports <b>.onnx</b>,
          executados em CPU. Depois de validar um modelo, vincule-o a um projeto
          e mapeie suas classes.
        </p>
      </div>
      {query.isPending ? (
        <Loading />
      ) : query.error ? (
        <ErrorState error={query.error} retry={() => void query.refetch()} />
      ) : query.data?.length ? (
        <div className="model-grid">
          {query.data.map((model) => (
            <div className="model-card panel" key={model.id}>
              <div className="model-card-top">
                <div className="model-file-icon">
                  <FileBox size={27} />
                </div>
                <Badge status={model.status} />
              </div>
              <h3>{model.name}</h3>
              <p className="model-filename">{model.filename}</p>
              <div className="model-chips">
                <span>
                  {model.filename.endsWith(".onnx")
                    ? "ONNX Runtime"
                    : "PyTorch"}
                </span>
                <span>CPU</span>
                <span>Detecção</span>
              </div>
              {model.status === "ready" && (
                <>
                  <div className="model-class-title">
                    {Object.keys(model.classes).length} CLASSES DISPONÍVEIS
                  </div>
                  <div className="class-chips">
                    {Object.entries(model.classes)
                      .slice(0, 12)
                      .map(([index, name]) => (
                        <span key={index}>
                          <code>{index}</code> {name}
                        </span>
                      ))}
                    {Object.keys(model.classes).length > 12 && (
                      <span>+{Object.keys(model.classes).length - 12}</span>
                    )}
                  </div>
                </>
              )}
              {model.error && <p className="inline-error">{model.error}</p>}
              {model.status === "validating" && (
                <p className="muted">
                  Validando entrada, saída e inferência em CPU…
                </p>
              )}
              {me.user.is_admin && (
                <Button
                  variant="danger"
                  onClick={() => setDeleting(model)}
                  aria-label={`Excluir modelo ${model.name}`}
                >
                  <Trash2 size={15} /> Excluir modelo
                </Button>
              )}
            </div>
          ))}
        </div>
      ) : (
        <Empty
          icon={<Cpu size={31} />}
          title="Um impulso para suas anotações"
          description="Adicione um modelo treinado para gerar sugestões. Cada resultado passa pelo olhar da sua equipe."
          action={
            me.user.is_admin && (
              <Button onClick={() => setUpload(true)}>
                <Upload size={16} /> Enviar modelo
              </Button>
            )
          }
        />
      )}
      <div className="workspace-tip">
        <div className="tip-icon">
          <Shield size={22} />
        </div>
        <div>
          <strong>Modelos de fontes confiáveis</strong>
          <p>
            O envio é restrito a administradores. Arquivos PyTorch podem
            executar código durante o carregamento.
          </p>
        </div>
      </div>
      {upload && <UploadModel onClose={() => setUpload(false)} />}
      {deleting && (
        <DeleteConfirm
          name={deleting.name}
          kind="Modelo"
          detail="O arquivo e os vínculos com projetos serão removidos. Sugestões já geradas permanecem no histórico."
          endpoint={`/models/${deleting.id}`}
          onClose={() => setDeleting(null)}
          onDeleted={() => {
            setDeleting(null);
            void client.invalidateQueries({ queryKey: ["models"] });
            void client.invalidateQueries({ queryKey: ["bindings"] });
          }}
        />
      )}
    </>
  );
}

function UploadModel({ onClose }: { onClose: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null),
    [name, setName] = useState(""),
    [busy, setBusy] = useState(false);
  const toast = useToast(),
    client = useQueryClient();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!file) return;
    setBusy(true);
    try {
      const body = new FormData();
      body.append("file", file);
      body.append("name", name);
      await api("/models", { method: "POST", body });
      await client.invalidateQueries({ queryKey: ["models"] });
      toast("Modelo enviado para validação em CPU.");
      onClose();
    } catch (e) {
      toast(errorMessage(e), true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Um novo modelo na equipe"
      description="Envie um detector Ultralytics .pt ou um export .onnx compatível."
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <form onSubmit={submit}>
        <label>
          Nome do modelo
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Ex.: Detector de peças v2"
            required
            maxLength={120}
          />
        </label>
        <input
          type="file"
          ref={input}
          accept=".pt,.onnx"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) {
              setFile(f);
              if (!name) setName(f.name.replace(/\.[^.]+$/, ""));
            }
          }}
        />
        <button
          className="file-select"
          type="button"
          onClick={() => input.current?.click()}
          disabled={busy}
        >
          <FileBox size={28} />
          <strong>{file?.name || "Selecionar arquivo do modelo"}</strong>
          <span>
            {file
              ? `${(file.size / 1024 / 1024).toFixed(1)} MB`
              : "PyTorch (.pt) ou ONNX (.onnx) · até 1 GB"}
          </span>
        </button>
        <div className="info-banner">
          <Shield size={18} />
          <p>
            Envie apenas arquivos de fontes confiáveis. A validação executa o
            modelo no servidor.
          </p>
        </div>
        <div className="modal-actions">
          <Button
            variant="secondary"
            type="button"
            onClick={onClose}
            disabled={busy}
          >
            Cancelar
          </Button>
          <Button busy={busy} disabled={!file || !name.trim()}>
            <Upload size={16} /> Enviar e validar
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export function TeamPage({ me }: { me: Me }) {
  const query = useQuery({
    queryKey: ["users"],
    queryFn: () => api<User[]>("/users"),
    enabled: me.user.is_admin,
  });
  const [create, setCreate] = useState(false),
    [reset, setReset] = useState<User | null>(null);
  const toast = useToast(),
    client = useQueryClient();
  const toggle = async (user: User) => {
    if (
      !window.confirm(
        `${user.active ? "Desativar" : "Reativar"} a conta de ${user.name}?`,
      )
    )
      return;
    try {
      await api(`/users/${user.id}`, json("PATCH", { active: !user.active }));
      await client.invalidateQueries({ queryKey: ["users"] });
      toast("Conta atualizada.");
    } catch (e) {
      toast(errorMessage(e), true);
    }
  };
  if (!me.user.is_admin)
    return (
      <Empty
        icon={<Shield size={28} />}
        title="Área da administração"
        description="Peça ao administrador para gerenciar as contas da equipe."
      />
    );
  return (
    <>
      <div className="page-heading">
        <div>
          <span className="eyebrow">UM DATASET SE FAZ EM EQUIPE</span>
          <h1>
            Pessoas
            <span aria-hidden="true" className="title-dot">
              .
            </span>
          </h1>
          <p>Gerencie quem dá vida aos seus projetos.</p>
        </div>
        <Button onClick={() => setCreate(true)}>
          <UserPlus size={17} /> Nova pessoa
        </Button>
      </div>
      <div className="panel">
        <div className="panel-heading">
          <div>
            <h2>
              <Users size={19} /> Equipe do workspace
            </h2>
            <p>
              O acesso a cada projeto é definido pelo responsável na aba
              Configurações.
            </p>
          </div>
          <span className="badge">{query.data?.length || 0} pessoas</span>
        </div>
        {query.isPending ? (
          <Loading />
        ) : query.error ? (
          <ErrorState error={query.error} />
        ) : (
          <div className="team-table">
            <div className="table-head">
              <span>PESSOA</span>
              <span>PERFIL</span>
              <span>ESTADO</span>
              <span />
            </div>
            {query.data?.map((user) => (
              <div className="team-row" key={user.id}>
                <div>
                  <span className="avatar">
                    {user.name.slice(0, 2).toUpperCase()}
                  </span>
                  <span>
                    <strong>{user.name}</strong>
                    <small>{user.email}</small>
                  </span>
                </div>
                <span>{user.is_admin ? "Administrador" : "Anotador"}</span>
                <Badge status={user.active ? "ready" : "error"} />
                <div>
                  <button
                    className="icon-button"
                    title="Redefinir senha"
                    aria-label={`Redefinir senha de ${user.name}`}
                    onClick={() => setReset(user)}
                  >
                    <KeyRound size={16} />
                  </button>
                  <Button
                    variant="ghost"
                    disabled={user.id === me.user.id}
                    onClick={() => void toggle(user)}
                  >
                    {user.active ? "Desativar" : "Reativar"}
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
      {create && <UserModal onClose={() => setCreate(false)} />}{" "}
      {reset && <UserModal account={reset} onClose={() => setReset(null)} />}
    </>
  );
}

function UserModal({
  account,
  onClose,
}: {
  account?: User;
  onClose: () => void;
}) {
  const [name, setName] = useState(""),
    [email, setEmail] = useState(""),
    [password, setPassword] = useState(""),
    [isAdmin, setIsAdmin] = useState(false),
    [busy, setBusy] = useState(false);
  const toast = useToast(),
    client = useQueryClient();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api(
        `/users${account ? `/${account.id}` : ""}`,
        json(
          account ? "PATCH" : "POST",
          account ? { password } : { name, email, password, is_admin: isAdmin },
        ),
      );
      await client.invalidateQueries({ queryKey: ["users"] });
      toast(
        account
          ? "Senha redefinida. As sessões anteriores foram encerradas."
          : "Conta criada. Adicione a pessoa aos projetos desejados.",
      );
      onClose();
    } catch (e) {
      toast(errorMessage(e), true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={account ? "Redefinir senha" : "Uma nova pessoa na equipe"}
      description={
        account
          ? `Defina uma nova senha para ${account.name}.`
          : "Crie uma conta e compartilhe o acesso com sua equipe."
      }
      onClose={onClose}
    >
      <form onSubmit={submit}>
        {!account && (
          <>
            <label>
              Nome
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                maxLength={100}
              />
            </label>
            <label>
              E-mail
              <input
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                type="email"
                required
                maxLength={254}
              />
            </label>
          </>
        )}
        <label>
          {account ? "Nova senha" : "Senha inicial"}
          <input
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            type="password"
            autoComplete="new-password"
            minLength={10}
            maxLength={200}
            required
            placeholder="Pelo menos 10 caracteres"
          />
        </label>
        {!account && (
          <label className="checkbox-label">
            <input
              type="checkbox"
              checked={isAdmin}
              onChange={(e) => setIsAdmin(e.target.checked)}
            />{" "}
            Acesso de administrador
          </label>
        )}
        <div className="modal-actions">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button busy={busy}>
            {account ? "Redefinir senha" : "Criar conta"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
