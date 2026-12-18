import { createContext, useContext, useEffect, useRef, useState } from "react";
import type { ReactNode, ButtonHTMLAttributes } from "react";
import {
  Check,
  CheckCircle2,
  CircleAlert,
  Loader2,
  ScanLine,
  X,
} from "lucide-react";

type Toast = (message: string, error?: boolean) => void;
export const ToastContext = createContext<Toast>(() => {});
export const useToast = () => useContext(ToastContext);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<
    { id: number; message: string; error: boolean }[]
  >([]);
  const notify: Toast = (message, error = false) => {
    const id = Date.now() + Math.random();
    setItems((old) => [...old.slice(-3), { id, message, error }]);
    window.setTimeout(
      () => setItems((old) => old.filter((item) => item.id !== id)),
      6500,
    );
  };
  return (
    <ToastContext.Provider value={notify}>
      {children}
      <div className="toasts" aria-live="polite">
        {items.map((item) => (
          <div key={item.id} className={`toast ${item.error ? "error" : ""}`}>
            {item.error ? (
              <CircleAlert size={18} />
            ) : (
              <CheckCircle2 size={18} />
            )}
            <span>{item.message}</span>
            <button
              onClick={() =>
                setItems((old) => old.filter((x) => x.id !== item.id))
              }
              aria-label="Fechar aviso"
            >
              <X size={15} />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function Button({
  children,
  variant = "primary",
  busy,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "ghost" | "danger";
  busy?: boolean;
}) {
  return (
    <button
      {...props}
      disabled={props.disabled || busy}
      className={`button ${variant} ${props.className || ""}`}
    >
      {busy && <Loader2 className="spin" size={16} />} {children}
    </button>
  );
}

export function Brand({ small = false }: { small?: boolean }) {
  return (
    <div className={`brand ${small ? "small" : ""}`}>
      <span className="brand-icon">
        <ScanLine size={small ? 22 : 27} />
      </span>
      <span>
        anota<span className="brand-dot">.</span>
      </span>
    </div>
  );
}

export function Modal({
  title,
  description,
  children,
  onClose,
  wide = false,
}: {
  title: string;
  description?: string;
  children: ReactNode;
  onClose: () => void;
  wide?: boolean;
}) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const listener = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        closeRef.current();
      }
    };
    document.addEventListener("keydown", listener, true);
    const previous = document.activeElement as HTMLElement;
    const handle = window.setTimeout(
      () =>
        document
          .querySelector<HTMLElement>(
            '[role="dialog"] input, [role="dialog"] textarea, [role="dialog"] button',
          )
          ?.focus(),
      10,
    );
    return () => {
      window.clearTimeout(handle);
      document.removeEventListener("keydown", listener, true);
      previous?.focus();
    };
  }, []);
  return (
    <div
      className="modal-scrim"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="modal-title"
        className={`modal ${wide ? "wide" : ""}`}
        onKeyDown={(e) => {
          if (e.key !== "Tab") return;
          const elements = [
            ...e.currentTarget.querySelectorAll<HTMLElement>(
              "button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href]",
            ),
          ].filter((el) => el.offsetParent !== null);
          const first = elements[0],
            last = elements[elements.length - 1];
          if (e.shiftKey && document.activeElement === first) {
            e.preventDefault();
            last?.focus();
          }
          if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first?.focus();
          }
        }}
      >
        <div className="modal-heading">
          <div>
            <h2 id="modal-title">{title}</h2>
            {description && <p>{description}</p>}
          </div>
          <button className="icon-button" aria-label="Fechar" onClick={onClose}>
            <X size={20} />
          </button>
        </div>
        {children}
      </section>
    </div>
  );
}

export function Empty({
  icon,
  title,
  description,
  action,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="empty">
      <div className="empty-icon">{icon}</div>
      <h3>{title}</h3>
      <p>{description}</p>
      {action}
    </div>
  );
}
export function Loading({ text = "Carregando…" }: { text?: string }) {
  return (
    <div className="loading">
      <Loader2 className="spin" size={22} />
      <span>{text}</span>
    </div>
  );
}
export function ErrorState({
  error,
  retry,
}: {
  error: Error;
  retry?: () => void;
}) {
  return (
    <div className="error-state">
      <CircleAlert size={22} />
      <div>
        <strong>Não foi possível carregar</strong>
        <p>{error.message}</p>
      </div>
      {retry && (
        <Button variant="secondary" onClick={retry}>
          Tentar novamente
        </Button>
      )}
    </div>
  );
}
export function Badge({ status }: { status: string }) {
  const names: Record<string, string> = {
    annotated: "Anotada",
    pending: "Pendente",
    suggested: "Sugestões",
    ready: "Pronto",
    validating: "Validando",
    error: "Erro",
    queued: "Na fila",
    running: "Processando",
    completed: "Concluída",
    cancelled: "Cancelada",
    failed: "Falhou",
  };
  return (
    <span className={`badge ${status}`}>
      {["annotated", "ready", "completed"].includes(status) ? (
        <Check size={11} />
      ) : (
        <span className="status-dot" />
      )}
      {names[status] || status}
    </span>
  );
}
export function Progress({ value }: { value: number }) {
  return (
    <div className="progress">
      <span style={{ width: `${Math.max(0, Math.min(100, value))}%` }} />
    </div>
  );
}
export const date = (value: number) =>
  new Date(value * 1000).toLocaleDateString("pt-BR", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
