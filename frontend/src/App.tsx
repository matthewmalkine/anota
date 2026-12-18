import { lazy, Suspense, useEffect, useState } from "react";
import type { FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Link,
  NavLink,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from "react-router-dom";
import {
  ArrowRight,
  Box,
  BrainCircuit,
  ChevronRight,
  Cpu,
  FolderKanban,
  Github,
  LogOut,
  ScanLine,
  ShieldCheck,
  Users,
} from "lucide-react";
import { api, errorMessage, json } from "./api";
import type { Me } from "./types";
import { Brand, Button, Loading, ToastProvider } from "./ui";
import { Dashboard } from "./Dashboard";
import { ProjectPage } from "./Project";
import { ModelsPage, TeamPage } from "./Management";
import { AISettingsPage } from "./AISettings";

const Editor = lazy(() =>
  import("./Editor").then((module) => ({ default: module.Editor })),
);

export function App() {
  const query = useQuery({
    queryKey: ["me"],
    queryFn: () => api<Me>("/auth/me"),
    retry: false,
  });
  const client = useQueryClient();
  const navigate = useNavigate();
  useEffect(() => {
    const expired = () => {
      client.setQueryData(["me"], null);
    };
    window.addEventListener("session-expired", expired);
    return () => window.removeEventListener("session-expired", expired);
  }, [client]);
  if (query.isPending)
    return (
      <div className="boot">
        <Brand />
        <Loading />
      </div>
    );
  if (!query.data)
    return (
      <ToastProvider>
        <Login
          onLogin={async () => {
            client.clear();
            await client.fetchQuery({
              queryKey: ["me"],
              queryFn: () => api<Me>("/auth/me"),
            });
            navigate("/");
          }}
        />
      </ToastProvider>
    );
  return (
    <ToastProvider>
      <Suspense fallback={<Loading />}>
        <Shell me={query.data} />
      </Suspense>
    </ToastProvider>
  );
}

function Login({ onLogin }: { onLogin: () => Promise<void> }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("/auth/login", json("POST", { email, password }));
      await onLogin();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className="login">
      <section className="login-story">
        <Brand />
        <div className="login-story-main">
          <span className="eyebrow">DA IMAGEM AO SEU PRÓXIMO MODELO</span>
          <h1>
            Um olhar humano.
            <br />
            <span>Mil possibilidades.</span>
          </h1>
          <p>
            Transforme imagens em datasets de qualidade, com a precisão da sua
            equipe e a ajuda da inteligência artificial.
          </p>
          <div className="vision-demo">
            <div className="demo-grid" />
            <div className="demo-box one">
              <span>
                objeto <b>0.98</b>
              </span>
            </div>
            <div className="demo-box two">
              <span>
                objeto <b>0.94</b>
              </span>
            </div>
            <div className="vision-caption">
              <ScanLine size={16} />
              <span>Visão computacional começa com uma boa anotação.</span>
            </div>
          </div>
        </div>
        <div className="login-foot">
          <span>Feito para quem treina o futuro.</span>
          <span>ANOTA / 01</span>
        </div>
      </section>
      <section className="login-form-panel">
        <div className="login-form">
          <div className="login-mark">
            <Box size={27} />
          </div>
          <span className="eyebrow">SEU ESPAÇO DE TRABALHO</span>
          <h2>Bom ter você aqui.</h2>
          <p>Entre para continuar seus projetos de anotação.</p>
          <form onSubmit={submit}>
            <label>
              E-mail
              <input
                autoFocus
                autoComplete="username"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="voce@empresa.com"
                required
              />
            </label>
            <label>
              Senha
              <input
                autoComplete="current-password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Sua senha"
                required
              />
            </label>
            {error && (
              <div className="inline-error" role="alert">
                {error}
              </div>
            )}
            <Button type="submit" busy={busy}>
              Entrar no workspace <ArrowRight size={17} />
            </Button>
          </form>
          <div className="login-note">
            <ShieldCheck size={17} />
            <span>
              Acesso restrito à sua equipe. Precisa de uma conta? Fale com o
              administrador.
            </span>
          </div>
        </div>
        <div className="login-copyright">
          Anota · Image annotation workspace
        </div>
      </section>
    </main>
  );
}

function Shell({ me }: { me: Me }) {
  const client = useQueryClient();
  const location = useLocation();
  const isEditor = /\/annotate\//.test(location.pathname);
  const logout = async () => {
    if (
      isEditor &&
      !window.confirm(
        "Sair da aplicação? Salve suas anotações antes de continuar.",
      )
    )
      return;
    await api("/auth/logout", json("POST"));
    client.clear();
    window.location.assign("/");
  };
  return (
    <div className={`app-shell ${isEditor ? "editor-shell" : ""}`}>
      <aside className="sidebar">
        <Link to="/" className="brand-link">
          <Brand />
        </Link>
        <div className="workspace-switch">
          <div className="workspace-avatar">A</div>
          <div>
            <strong>Meu workspace</strong>
            <span>Visão computacional</span>
          </div>
          <span className="live-dot" />
        </div>
        <span className="nav-label">WORKSPACE</span>
        <nav>
          <NavLink
            to="/"
            end
            className={({ isActive }) =>
              isActive || location.pathname.startsWith("/projects")
                ? "active"
                : ""
            }
          >
            <FolderKanban size={19} />
            <span>Projetos</span>
          </NavLink>
          <NavLink to="/models">
            <Cpu size={19} />
            <span>Modelos</span>
          </NavLink>
          {me.user.is_admin && (
            <>
              <NavLink to="/ai">
                <BrainCircuit size={19} />
                <span>IAs</span>
              </NavLink>
              <NavLink to="/team">
                <Users size={19} />
                <span>Equipe</span>
              </NavLink>
            </>
          )}
        </nav>
        <div className="sidebar-note">
          <div className="sidebar-note-icon">
            <ScanLine size={22} />
          </div>
          <strong>Você no controle.</strong>
          <p>A IA sugere. Sua equipe revisa e transforma em dados.</p>
          <span>
            HUMAN IN THE LOOP <span className="live-dot" />
          </span>
        </div>
        <div className="sidebar-bottom">
          <a href="/api/v1/docs" target="_blank" rel="noreferrer">
            <Github size={16} /> Documentação da API <ArrowRight size={14} />
          </a>
          <div className="user-card">
            <div className="avatar">
              {me.user.name.slice(0, 2).toUpperCase()}
            </div>
            <div>
              <strong>{me.user.name}</strong>
              <span>{me.user.is_admin ? "Administrador" : "Anotador"}</span>
            </div>
            <button
              onClick={() => void logout()}
              className="icon-button"
              title="Sair"
              aria-label="Sair"
            >
              <LogOut size={17} />
            </button>
          </div>
        </div>
      </aside>
      <div className="main-shell">
        <header className="topbar">
          <div>
            <span className="breadcrumb-root">Workspace</span>
            <ChevronRight size={14} />
            <span>
              {location.pathname.startsWith("/models")
                ? "Modelos"
                : location.pathname.startsWith("/team")
                  ? "Equipe"
                  : location.pathname.startsWith("/ai")
                    ? "IAs"
                    : "Projetos"}
            </span>
            {isEditor && (
              <>
                <ChevronRight size={14} />
                <span>Anotação</span>
              </>
            )}
          </div>
          <div className="topbar-right">
            <span className="connection">
              <span className="live-dot" /> Workspace conectado
            </span>
            <span className="topbar-avatar">
              {me.user.name[0].toUpperCase()}
            </span>
          </div>
        </header>
        <main className={isEditor ? "editor-main" : "page-content"}>
          <Routes>
            <Route path="/" element={<Dashboard />} />
            <Route
              path="/projects/:projectId"
              element={<ProjectPage me={me} />}
            />
            <Route
              path="/projects/:projectId/annotate/:imageId"
              element={<Editor me={me} />}
            />
            <Route path="/models" element={<ModelsPage me={me} />} />
            {me.user.is_admin && <Route path="/ai" element={<AISettingsPage />} />}
            <Route path="/team" element={<TeamPage me={me} />} />
            <Route path="*" element={<Dashboard />} />
          </Routes>
        </main>
        {!isEditor && (
          <footer className="app-footer">
            <span>Organize. Anote. Evolua.</span>
            <span>
              ANOTA WORKSPACE <span className="footer-separator">/</span> v0.1
            </span>
          </footer>
        )}
      </div>
    </div>
  );
}
