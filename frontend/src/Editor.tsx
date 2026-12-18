import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useBlocker, useNavigate, useParams } from "react-router-dom";
import Konva from "konva";
import {
  Group,
  Image as KImage,
  Layer,
  Rect,
  Stage,
  Text,
  Transformer,
} from "react-konva";
import {
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  Download,
  Hand,
  Maximize,
  MousePointer2,
  Redo2,
  Save,
  ScanLine,
  Sparkles,
  SquareDashed,
  Tag,
  Trash2,
  Undo2,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { api, ApiError, errorMessage, fileUrl, json } from "./api";
import type { Box, ImageDetail, Label, Me, Project } from "./types";
import { Badge, Button, ErrorState, Loading, Modal, useToast } from "./ui";
import { PredictModal } from "./Project";

type Tool = "select" | "draw" | "pan";
const copyBoxes = (boxes: Box[]) => boxes.map((box) => ({ ...box }));
const annotationBoxes = (boxes: Box[]) =>
  boxes.map(({ id, label_id, x, y, width, height }) => ({
    id,
    label_id,
    x,
    y,
    width,
    height,
  }));

export function Editor({ me }: { me: Me }) {
  const { projectId = "", imageId = "" } = useParams();
  const project = useQuery({
    queryKey: ["project", projectId],
    queryFn: () => api<Project>(`/projects/${projectId}`),
  });
  const labels = useQuery({
    queryKey: ["labels", projectId],
    queryFn: () => api<Label[]>(`/projects/${projectId}/labels`),
  });
  const image = useQuery({
    queryKey: ["image", imageId],
    queryFn: () => api<ImageDetail>(`/images/${imageId}`),
    refetchInterval: 5000,
  });
  if (image.error || project.error || labels.error)
    return (
      <ErrorState error={(image.error || project.error || labels.error)!} />
    );
  if (!image.data || !project.data || !labels.data)
    return <Loading text="Preparando seu espaço de anotação…" />;
  if (image.data.project_id !== projectId)
    return (
      <ErrorState error={new Error("A imagem não pertence a este projeto.")} />
    );
  return (
    <EditorWorkspace
      key={imageId}
      image={image.data}
      project={project.data}
      labels={labels.data}
      me={me}
    />
  );
}

function EditorWorkspace({
  image,
  project,
  labels,
  me,
}: {
  image: ImageDetail;
  project: Project;
  labels: Label[];
  me: Me;
}) {
  const initialPrediction =
    image.status === "pending" ? image.predictions[0] : undefined;
  const [boxes, setBoxes] = useState<Box[]>(() =>
    copyBoxes(initialPrediction?.boxes || image.boxes),
  );
  const [suggested, setSuggested] = useState<Set<string>>(
    () => new Set(initialPrediction?.boxes.map((b) => b.id) || []),
  );
  const [predictionId, setPredictionId] = useState(initialPrediction?.id || "");
  const [addedPredictions, setAddedPredictions] = useState<Set<string>>(
    () => new Set(initialPrediction ? [initialPrediction.id] : []),
  );
  const [selected, setSelected] = useState<string | null>(null),
    [activeLabel, setActiveLabel] = useState(
      labels.find((l) => !l.archived)?.id || "",
    );
  const [tool, setTool] = useState<Tool>("select"),
    [busy, setBusy] = useState(false),
    [predict, setPredict] = useState(false),
    [help, setHelp] = useState(false),
    [conflict, setConflict] = useState(false);
  const [revision, setRevision] = useState(image.revision),
    [saved, setSaved] = useState(JSON.stringify(annotationBoxes(image.boxes)));
  const [history, setHistory] = useState<Box[][]>([]),
    [future, setFuture] = useState<Box[][]>([]);
  const [size, setSize] = useState({ width: 800, height: 600 }),
    [zoom, setZoom] = useState(1),
    [offset, setOffset] = useState({ x: 0, y: 0 });
  const [bitmap, setBitmap] = useState<HTMLImageElement | null>(null),
    [bitmapError, setBitmapError] = useState(false);
  const [draft, setDraft] = useState<Box | null>(null),
    [space, setSpace] = useState(false);
  const container = useRef<HTMLDivElement>(null),
    stageRef = useRef<Konva.Stage>(null),
    transformer = useRef<Konva.Transformer>(null),
    nodes = useRef<Record<string, Konva.Rect>>({});
  const drawingStart = useRef<{ x: number; y: number } | null>(null),
    dirtyRef = useRef(false),
    saveRef = useRef<(next?: boolean) => Promise<void>>(async () => {});
  const navigate = useNavigate(),
    client = useQueryClient(),
    toast = useToast();
  const editable = !project.archived && !busy;
  const dirty = JSON.stringify(annotationBoxes(boxes)) !== saved;
  dirtyRef.current = dirty;
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      dirtyRef.current && currentLocation.pathname !== nextLocation.pathname,
  );
  const labelMap = new Map(labels.map((l) => [l.id, l]));
  const active = labels.filter((l) => !l.archived);
  const selectedBox = boxes.find((b) => b.id === selected);

  useEffect(() => {
    const node = container.current;
    if (!node) return;
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0].contentRect;
      setSize({ width: rect.width, height: rect.height });
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const img = new window.Image();
    img.onload = () => setBitmap(img);
    img.onerror = () => setBitmapError(true);
    img.src = fileUrl(image.id);
    return () => {
      img.onload = null;
      img.onerror = null;
    };
  }, [image.id]);
  const fit = useCallback(() => {
    const scale = Math.min(
      (size.width - 100) / image.width,
      (size.height - 100) / image.height,
      2,
    );
    setZoom(Math.max(0.01, scale));
    setOffset({
      x: (size.width - image.width * scale) / 2,
      y: (size.height - image.height * scale) / 2,
    });
  }, [size.width, size.height, image.width, image.height]);
  useEffect(() => {
    fit();
  }, [fit, bitmap]);
  useEffect(() => {
    transformer.current?.nodes(
      selected && nodes.current[selected] && tool === "select"
        ? [nodes.current[selected]]
        : [],
    );
    transformer.current?.getLayer()?.batchDraw();
  }, [selected, boxes, tool]);
  useEffect(() => {
    const listener = (e: BeforeUnloadEvent) => {
      if (dirtyRef.current) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", listener);
    return () => window.removeEventListener("beforeunload", listener);
  }, []);
  const latestPrediction = image.predictions[0];
  useEffect(() => {
    // A job may finish while this image is open. Only hydrate an untouched, pending editor.
    if (
      latestPrediction &&
      image.status === "pending" &&
      !predictionId &&
      !dirtyRef.current &&
      boxes.length === 0
    ) {
      setBoxes(copyBoxes(latestPrediction.boxes));
      setSuggested(new Set(latestPrediction.boxes.map((b) => b.id)));
      setPredictionId(latestPrediction.id);
      setAddedPredictions(new Set([latestPrediction.id]));
    }
  }, [latestPrediction, predictionId, image.status, boxes.length]);

  const change = (next: Box[]) => {
    if (!editable) return;
    setHistory((old) => [...old.slice(-49), copyBoxes(boxes)]);
    setFuture([]);
    setBoxes(next);
  };
  const update = (id: string, patch: Partial<Box>) =>
    change(boxes.map((box) => (box.id === id ? { ...box, ...patch } : box)));
  const remove = (id: string) => {
    change(boxes.filter((b) => b.id !== id));
    if (selected === id) setSelected(null);
  };
  const undo = () => {
    if (!history.length || !editable) return;
    setFuture((old) => [copyBoxes(boxes), ...old]);
    setBoxes(copyBoxes(history[history.length - 1]));
    setHistory((old) => old.slice(0, -1));
    setSelected(null);
  };
  const redo = () => {
    if (!future.length || !editable) return;
    setHistory((old) => [...old, copyBoxes(boxes)]);
    setBoxes(copyBoxes(future[0]));
    setFuture((old) => old.slice(1));
    setSelected(null);
  };
  const go = (id: string | null) => {
    if (id) navigate(`/projects/${project.id}/annotate/${id}`);
  };
  const save = async (next = false) => {
    if (busy || project.archived) return;
    setBusy(true);
    try {
      const result = await api<ImageDetail>(
        `/images/${image.id}/annotations`,
        json("PUT", {
          expected_revision: revision,
          boxes: annotationBoxes(boxes),
        }),
      );
      setRevision(result.revision);
      setSaved(JSON.stringify(annotationBoxes(boxes)));
      dirtyRef.current = false;
      setSuggested(new Set());
      setConflict(false);
      client.setQueryData(["image", image.id], { ...image, ...result });
      void client.invalidateQueries({ queryKey: ["project", project.id] });
      void client.invalidateQueries({ queryKey: ["projects"] });
      void client.invalidateQueries({ queryKey: ["images", project.id] });
      toast(
        boxes.length
          ? "Anotação salva e TXT atualizado."
          : "Imagem confirmada sem objetos. TXT vazio criado.",
      );
      if (next && image.next_id) go(image.next_id);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) setConflict(true);
      toast(errorMessage(e), true);
    } finally {
      setBusy(false);
    }
  };
  saveRef.current = save;

  const zoomAt = (
    factor: number,
    point = { x: size.width / 2, y: size.height / 2 },
  ) => {
    const next = Math.max(0.02, Math.min(10, zoom * factor));
    const origin = {
      x: (point.x - offset.x) / zoom,
      y: (point.y - offset.y) / zoom,
    };
    setZoom(next);
    setOffset({ x: point.x - origin.x * next, y: point.y - origin.y * next });
  };
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (
        target.closest('input,textarea,select,[role="dialog"]') ||
        document.querySelector('[role="dialog"]')
      )
        return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void saveRef.current(e.shiftKey);
        return;
      }
      if (e.code === "Space") {
        e.preventDefault();
        setSpace(true);
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        redo();
        return;
      }
      if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        if (selected) remove(selected);
      }
      if (e.key.toLowerCase() === "b") setTool("draw");
      if (e.key.toLowerCase() === "v") setTool("select");
      if (e.key.toLowerCase() === "h") setTool("pan");
      if (!e.ctrlKey && !e.metaKey && !e.altKey) {
        const shortcut = active.find(
          (label) => label.hotkey === e.key.toLowerCase(),
        );
        if (shortcut) {
          setActiveLabel(shortcut.id);
          if (selected && tool === "select") {
            update(selected, { label_id: shortcut.id });
          } else {
            setTool("draw");
          }
        }
      }
      if (e.key === "Escape") {
        setSelected(null);
        setDraft(null);
        drawingStart.current = null;
      }
      if (e.key === "ArrowRight" && !e.ctrlKey) go(image.next_id);
      if (e.key === "ArrowLeft" && !e.ctrlKey) go(image.previous_id);
      const number = Number(e.key);
      if (
        !active.some((label) => label.hotkey === e.key) &&
        number >= 1 &&
        number <= 9 &&
        active[number - 1]
      ) {
        setActiveLabel(active[number - 1].id);
        if (selected && tool === "select")
          update(selected, { label_id: active[number - 1].id });
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === "Space") setSpace(false);
    };
    const blur = () => setSpace(false);
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  });

  const point = () => {
    const p = stageRef.current?.getPointerPosition();
    if (!p) return null;
    return {
      x: Math.max(0, Math.min(image.width, (p.x - offset.x) / zoom)),
      y: Math.max(0, Math.min(image.height, (p.y - offset.y) / zoom)),
    };
  };
  const pointerDown = (e: Konva.KonvaEventObject<MouseEvent | TouchEvent>) => {
    if (tool === "pan" || space || !editable) return;
    const p = point();
    if (!p) return;
    if (tool === "draw") {
      if (!activeLabel) {
        toast("Crie ou selecione uma label antes de desenhar.", true);
        return;
      }
      const raw = stageRef.current!.getPointerPosition()!;
      const x = (raw.x - offset.x) / zoom,
        y = (raw.y - offset.y) / zoom;
      if (x < 0 || y < 0 || x > image.width || y > image.height) return;
      drawingStart.current = p;
      setSelected(null);
      setDraft({
        id: crypto.randomUUID(),
        label_id: activeLabel,
        x: p.x,
        y: p.y,
        width: 0,
        height: 0,
      });
    } else if (
      e.target === stageRef.current ||
      e.target.getClassName() === "Image"
    )
      setSelected(null);
  };
  const pointerMove = () => {
    const start = drawingStart.current,
      p = point();
    if (!start || !p || !draft) return;
    setDraft({
      ...draft,
      x: Math.min(p.x, start.x),
      y: Math.min(p.y, start.y),
      width: Math.abs(p.x - start.x),
      height: Math.abs(p.y - start.y),
    });
  };
  const pointerUp = () => {
    if (draft && draft.width >= 1 && draft.height >= 1) {
      change([...boxes, draft]);
      setSelected(draft.id);
      setTool("draw");
    }
    drawingStart.current = null;
    setDraft(null);
  };
  const loadPrediction = (id: string, apply = false) => {
    if (!id || (image.status === "annotated" && !apply)) {
      setPredictionId(id);
      return;
    }
    if (image.status === "annotated" && addedPredictions.has(id)) return;
    const prediction = image.predictions.find((p) => p.id === id);
    if (!prediction) return;
    const existing = copyBoxes(prediction.boxes).map((b) => ({
      ...b,
      id: crypto.randomUUID(),
    }));
    const next =
      image.status === "annotated" ? [...boxes, ...existing] : existing;
    if (
      image.status === "pending" &&
      dirty &&
      !window.confirm(
        "Substituir as caixas atuais pelas sugestões desta execução?",
      )
    )
      return;
    setPredictionId(id);
    change(next);
    setAddedPredictions((old) => new Set([...old, id]));
    setSuggested((old) => new Set([...old, ...existing.map((b) => b.id)]));
    setSelected(null);
    toast(
      image.status === "annotated"
        ? "Sugestões adicionadas à revisão."
        : "Sugestões carregadas para revisão.",
    );
  };
  const downloadDraft = () => {
    const blob = new Blob(
      [
        JSON.stringify(
          {
            image_id: image.id,
            expected_revision: revision,
            boxes: annotationBoxes(boxes),
          },
          null,
          2,
        ),
      ],
      { type: "application/json" },
    );
    const url = URL.createObjectURL(blob),
      a = document.createElement("a");
    a.href = url;
    a.download = `rascunho-${image.relative_path.split("/").pop()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="annotation-workspace">
      <header className="editor-header">
        <div className="editor-file">
          <Link
            to={`/projects/${project.id}`}
            className="icon-button"
            aria-label="Voltar ao projeto"
          >
            <ArrowLeft size={20} />
          </Link>
          <div>
            <strong title={image.relative_path}>{image.relative_path}</strong>
            <span>
              {project.name} <i /> {image.width} × {image.height} px
            </span>
          </div>
          <Badge status={image.status} />
        </div>
        <div className="editor-header-actions">
          <span className={`save-indicator ${dirty ? "unsaved" : ""}`}>
            <span />
            {dirty
              ? "Alterações não salvas"
              : image.revision !== revision
                ? "Versão no servidor atualizada"
                : "Tudo salvo"}
          </span>
          <Button
            variant="secondary"
            onClick={() => setPredict(true)}
            disabled={!editable || !active.length}
          >
            <Sparkles size={16} /> Pré-anotar
          </Button>
          <Button
            onClick={() => void save(false)}
            busy={busy}
            disabled={project.archived}
          >
            <Save size={16} /> Salvar
          </Button>
          <Button
            variant="secondary"
            onClick={() => void save(true)}
            disabled={busy || project.archived || !image.next_id}
          >
            Salvar e próxima <ChevronRight size={16} />
          </Button>
        </div>
      </header>
      {project.archived && (
        <div className="editor-banner">
          Projeto arquivado. Restaure-o nas configurações para editar.
        </div>
      )}
      {conflict && (
        <div className="editor-conflict">
          <span>
            Há uma versão mais recente no servidor. Seu rascunho continua aqui.
          </span>
          <button onClick={downloadDraft}>
            <Download size={15} /> Baixar rascunho
          </button>
          <button
            onClick={() => {
              if (
                window.confirm(
                  "Descartar este rascunho e carregar a versão do servidor?",
                )
              ) {
                dirtyRef.current = false;
                window.location.reload();
              }
            }}
          >
            Carregar versão atual
          </button>
        </div>
      )}
      <div className="editor-body">
        <aside className="canvas-tools">
          <ToolButton
            active={tool === "select"}
            onClick={() => setTool("select")}
            title="Selecionar · V"
          >
            <MousePointer2 size={20} />
          </ToolButton>
          <ToolButton
            active={tool === "draw"}
            onClick={() => setTool("draw")}
            title="Desenhar caixa · B"
          >
            <SquareDashed size={20} />
          </ToolButton>
          <ToolButton
            active={tool === "pan"}
            onClick={() => setTool("pan")}
            title="Mover imagem · H ou Espaço"
          >
            <Hand size={20} />
          </ToolButton>
          <hr />
          <ToolButton
            disabled={!history.length || !editable}
            onClick={undo}
            title="Desfazer · Ctrl Z"
          >
            <Undo2 size={19} />
          </ToolButton>
          <ToolButton
            disabled={!future.length || !editable}
            onClick={redo}
            title="Refazer · Ctrl Shift Z"
          >
            <Redo2 size={19} />
          </ToolButton>
          <hr />
          <ToolButton onClick={() => zoomAt(1.25)} title="Aproximar">
            <ZoomIn size={19} />
          </ToolButton>
          <ToolButton onClick={() => zoomAt(0.8)} title="Afastar">
            <ZoomOut size={19} />
          </ToolButton>
          <ToolButton onClick={fit} title="Ajustar imagem · 0">
            <Maximize size={19} />
          </ToolButton>
          <div className="tools-bottom">
            <ToolButton
              onClick={() => setHelp(true)}
              title="Atalhos de teclado"
            >
              <CircleHelp size={20} />
            </ToolButton>
          </div>
        </aside>
        <div
          className={`canvas-container tool-${space ? "pan" : tool}`}
          ref={container}
        >
          {bitmap ? (
            <Stage
              ref={stageRef}
              width={size.width}
              height={size.height}
              x={offset.x}
              y={offset.y}
              scaleX={zoom}
              scaleY={zoom}
              draggable={tool === "pan" || space}
              onDragEnd={(e) => {
                if (e.target === stageRef.current)
                  setOffset({ x: e.target.x(), y: e.target.y() });
              }}
              onMouseDown={pointerDown}
              onTouchStart={pointerDown}
              onMouseMove={pointerMove}
              onTouchMove={pointerMove}
              onMouseUp={pointerUp}
              onTouchEnd={pointerUp}
              onMouseLeave={() => {
                if (drawingStart.current) pointerUp();
              }}
              onWheel={(e) => {
                e.evt.preventDefault();
                zoomAt(
                  e.evt.deltaY < 0 ? 1.12 : 1 / 1.12,
                  stageRef.current?.getPointerPosition() || undefined,
                );
              }}
            >
              <Layer>
                <KImage
                  image={bitmap}
                  width={image.width}
                  height={image.height}
                  shadowColor="#000"
                  shadowBlur={30}
                  shadowOpacity={0.2}
                />
                <Group
                  clipX={0}
                  clipY={0}
                  clipWidth={image.width}
                  clipHeight={image.height}
                >
                  {[...boxes, ...(draft ? [draft] : [])].map((box, index) => {
                    const label = labelMap.get(box.label_id),
                      color = label?.color || "#a3e0ba",
                      isSuggested = suggested.has(box.id);
                    return (
                      <Group key={box.id}>
                        <Rect
                          ref={(node) => {
                            if (node) nodes.current[box.id] = node;
                            else delete nodes.current[box.id];
                          }}
                          x={box.x}
                          y={box.y}
                          width={box.width}
                          height={box.height}
                          stroke={color}
                          strokeWidth={(selected === box.id ? 2.5 : 1.7) / zoom}
                          fill={
                            selected === box.id ? `${color}20` : `${color}09`
                          }
                          dash={isSuggested ? [7 / zoom, 4 / zoom] : undefined}
                          draggable={tool === "select" && editable && !space}
                          onClick={(e) => {
                            if (tool === "select" && !space) {
                              e.cancelBubble = true;
                              setSelected(box.id);
                              setActiveLabel(box.label_id);
                            }
                          }}
                          onTap={(e) => {
                            if (tool === "select" && !space) {
                              e.cancelBubble = true;
                              setSelected(box.id);
                              setActiveLabel(box.label_id);
                            }
                          }}
                          onDragEnd={(e) => {
                            if (e.target === nodes.current[box.id])
                              update(box.id, {
                                x: Math.max(
                                  0,
                                  Math.min(
                                    image.width - box.width,
                                    e.target.x(),
                                  ),
                                ),
                                y: Math.max(
                                  0,
                                  Math.min(
                                    image.height - box.height,
                                    e.target.y(),
                                  ),
                                ),
                              });
                          }}
                          onTransformEnd={() => {
                            const node = nodes.current[box.id];
                            const width = Math.max(
                                1,
                                Math.min(
                                  image.width,
                                  node.width() * node.scaleX(),
                                ),
                              ),
                              height = Math.max(
                                1,
                                Math.min(
                                  image.height,
                                  node.height() * node.scaleY(),
                                ),
                              );
                            node.scaleX(1);
                            node.scaleY(1);
                            update(box.id, {
                              x: Math.max(
                                0,
                                Math.min(image.width - width, node.x()),
                              ),
                              y: Math.max(
                                0,
                                Math.min(image.height - height, node.y()),
                              ),
                              width,
                              height,
                            });
                          }}
                        />
                        <Rect
                          x={box.x}
                          y={Math.max(0, box.y - 20 / zoom)}
                          width={
                            Math.max(50, (label?.name.length || 5) * 7 + 34) /
                            zoom
                          }
                          height={20 / zoom}
                          fill={color}
                          listening={false}
                        />
                        <Text
                          x={box.x + 5 / zoom}
                          y={Math.max(0, box.y - 20 / zoom) + 4 / zoom}
                          text={`${index + 1} · ${label?.name || "label"}${isSuggested ? " ✧" : ""}`}
                          fontSize={11 / zoom}
                          fill="#fff"
                          fontStyle="bold"
                          listening={false}
                        />
                      </Group>
                    );
                  })}
                </Group>
                <Transformer
                  ref={transformer}
                  rotateEnabled={false}
                  flipEnabled={false}
                  anchorSize={8}
                  borderStroke="#fff"
                  anchorStroke="#303847"
                  anchorFill="#fff"
                  boundBoxFunc={(old, next) =>
                    Math.abs(next.width) < 4 || Math.abs(next.height) < 4
                      ? old
                      : next
                  }
                />
              </Layer>
            </Stage>
          ) : bitmapError ? (
            <div className="canvas-message">
              Não foi possível abrir o arquivo da imagem. Atualize a página.
            </div>
          ) : (
            <Loading text="Carregando imagem…" />
          )}
          <div className="canvas-hint">
            <span className="keycap">
              {tool === "draw" ? "B" : tool === "pan" ? "H" : "V"}
            </span>
            {tool === "draw"
              ? "Clique e arraste para desenhar uma caixa"
              : tool === "pan"
                ? "Arraste para mover a imagem"
                : "Selecione uma caixa para editar"}
            <span className="hint-divider" />
            <span>Scroll para zoom</span>
          </div>
          <div className="canvas-zoom">
            <button onClick={() => zoomAt(0.8)} aria-label="Diminuir zoom">
              −
            </button>
            <span>{Math.round(zoom * 100)}%</span>
            <button onClick={() => zoomAt(1.25)} aria-label="Aumentar zoom">
              +
            </button>
            <button onClick={fit} aria-label="Ajustar à tela">
              <Maximize size={14} />
            </button>
          </div>
        </div>
        <aside className="annotation-panel">
          <div className="annotation-section">
            <div className="annotation-section-title">
              <span>
                <Tag size={15} /> LABELS
              </span>
              <span>{active.length}</span>
            </div>
            {active.length ? (
              active.map((label, index) => (
                <button
                  key={label.id}
                  className={`editor-label ${activeLabel === label.id ? "active" : ""}`}
                  onClick={() => {
                    setActiveLabel(label.id);
                    if (selected && editable && tool === "select")
                      update(selected, { label_id: label.id });
                  }}
                >
                  <i style={{ background: label.color }} />
                  <span>{label.name}</span>
                  <kbd>{index < 9 ? index + 1 : "–"}</kbd>
                  {activeLabel === label.id && <Check size={14} />}
                </button>
              ))
            ) : (
              <div className="editor-empty">
                Cadastre as labels na aba Labels do projeto para começar.
              </div>
            )}
          </div>
          <div className="annotation-section prediction-section">
            <div className="annotation-section-title">
              <span>
                <Sparkles size={15} /> SUGESTÕES DE IA
              </span>
              <span>{image.predictions.length}</span>
            </div>
            {image.predictions.length ? (
              <>
                <select
                  aria-label="Execução de sugestões"
                  value={predictionId}
                  onChange={(e) => loadPrediction(e.target.value)}
                  disabled={!editable}
                >
                  <option value="">Selecionar execução…</option>
                  {image.predictions.map((p, i) => (
                    <option value={p.id} key={p.id}>
                      {p.source === "gemini"
                        ? "Gemini"
                        : p.source === "claude"
                          ? "Claude"
                          : p.source === "openai"
                            ? "GPT"
                            : "Modelo"} ·{" "}
                      {p.boxes.length} caixas ·{" "}
                      {new Date(p.created_at * 1000).toLocaleTimeString(
                        "pt-BR",
                        { hour: "2-digit", minute: "2-digit" },
                      )}
                      {i === 0 ? " · recente" : ""}
                    </option>
                  ))}
                </select>
                <p>
                  Caixas tracejadas são sugestões. Ajuste ou remova, depois
                  clique em salvar.
                </p>
                {predictionId && image.status === "annotated" && (
                  <button
                    className="text-link"
                    disabled={!editable || addedPredictions.has(predictionId)}
                    onClick={() => loadPrediction(predictionId, true)}
                  >
                    {addedPredictions.has(predictionId)
                      ? "Sugestões incluídas nesta revisão"
                      : "Adicionar caixas desta execução"}
                  </button>
                )}
              </>
            ) : (
              <>
                <p>
                  Um modelo pode dar o primeiro passo. Você tem a palavra final.
                </p>
                <button
                  className="editor-ai-button"
                  onClick={() => setPredict(true)}
                  disabled={!editable || !active.length}
                >
                  <Sparkles size={14} /> Gerar sugestões
                </button>
              </>
            )}
          </div>
          <div className="annotation-section objects-section">
            <div className="annotation-section-title">
              <span>
                <ScanLine size={15} /> OBJETOS
              </span>
              <span>{boxes.length}</span>
            </div>
            {boxes.length ? (
              <div className="object-list">
                {boxes.map((box, index) => (
                  <div
                    className={`object-row ${selected === box.id ? "selected" : ""}`}
                    key={box.id}
                  >
                    <button
                      className="object-main"
                      onClick={() => setSelected(box.id)}
                    >
                      <span
                        className="object-number"
                        style={{ color: labelMap.get(box.label_id)?.color }}
                      >
                        {String(index + 1).padStart(2, "0")}
                      </span>
                      <span>
                        <strong>
                          {labelMap.get(box.label_id)?.name ||
                            "Label arquivada"}
                        </strong>
                        <small>
                          {Math.round(box.width)} × {Math.round(box.height)} px{" "}
                          {box.confidence !== undefined &&
                            `· ${Math.round(box.confidence * 100)}%`}
                        </small>
                      </span>
                      {suggested.has(box.id) && <Sparkles size={12} />}
                    </button>
                    <button
                      className="icon-button"
                      disabled={!editable}
                      onClick={() => remove(box.id)}
                      aria-label={`Excluir caixa ${index + 1}`}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <div className="editor-empty">
                <SquareDashed size={29} />
                <strong>Um objeto de cada vez.</strong>
                <span>Selecione uma label e desenhe uma caixa na imagem.</span>
              </div>
            )}
          </div>
          {selectedBox && (
            <div className="annotation-section geometry">
              <div className="annotation-section-title">
                <span>COORDENADAS · PIXELS</span>
              </div>
              <div>
                {(["x", "y", "width", "height"] as const).map((key) => (
                  <label key={key}>
                    {
                      { x: "X", y: "Y", width: "Largura", height: "Altura" }[
                        key
                      ]
                    }
                    <input
                      type="number"
                      aria-label={`Caixa ${key}`}
                      value={Math.round(selectedBox[key] * 100) / 100}
                      step={1}
                      min={key === "width" || key === "height" ? 1 : 0}
                      disabled={!editable}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        if (!Number.isFinite(v)) return;
                        const patch = { ...selectedBox, [key]: v };
                        patch.x = Math.max(
                          0,
                          Math.min(image.width - 1, patch.x),
                        );
                        patch.y = Math.max(
                          0,
                          Math.min(image.height - 1, patch.y),
                        );
                        patch.width = Math.max(
                          1,
                          Math.min(image.width - patch.x, patch.width),
                        );
                        patch.height = Math.max(
                          1,
                          Math.min(image.height - patch.y, patch.height),
                        );
                        update(selectedBox.id, patch);
                      }}
                    />
                  </label>
                ))}
              </div>
            </div>
          )}
          <div className="annotation-bottom">
            <span className="live-dot" />
            <p>
              Salvar confirma todas as caixas visíveis e atualiza o TXT no
              servidor.
            </p>
          </div>
        </aside>
      </div>
      <footer className="editor-footer">
        <span>
          <span className="status-dot" /> {boxes.length} objetos <i />{" "}
          {suggested.size
            ? `${boxes.filter((b) => suggested.has(b.id)).length} sugestões em revisão`
            : "Anotação manual"}{" "}
          <i /> Formato YOLO
        </span>
        <div>
          <button
            onClick={() => go(image.previous_id)}
            disabled={!image.previous_id}
          >
            <ChevronLeft size={17} /> Anterior
          </button>
          <span>
            {image.ordinal} <small>/ {project.total}</small>
          </span>
          <button onClick={() => go(image.next_id)} disabled={!image.next_id}>
            Próxima <ChevronRight size={17} />
          </button>
        </div>
        <button onClick={() => setHelp(true)}>
          Atalhos <kbd>?</kbd>
        </button>
      </footer>
      {predict && (
        <PredictModal
          project={project}
          me={me}
          selectedIds={[image.id]}
          onClose={() => setPredict(false)}
          onStarted={() => setPredict(false)}
        />
      )}{" "}
      {help && (
        <Modal
          title="Mais rápido com o teclado"
          description="Atalhos para manter o foco na imagem."
          onClose={() => setHelp(false)}
        >
          <div className="shortcut-list">
            {[
              ["B", "Desenhar caixa"],
              ["V", "Selecionar e ajustar"],
              ["H / Espaço", "Mover imagem"],
              ["0", "Ajustar à tela"],
              ["1–9", "Selecionar label"],
              ["Delete", "Excluir caixa selecionada"],
              ["Ctrl / ⌘ Z", "Desfazer"],
              ["Ctrl / ⌘ Shift Z", "Refazer"],
              ["Ctrl / ⌘ S", "Salvar"],
              ["Ctrl / ⌘ Shift S", "Salvar e próxima"],
              ["← / →", "Navegar entre imagens"],
            ].map(([key, label]) => (
              <div key={key}>
                <span>{label}</span>
                <kbd>{key}</kbd>
              </div>
            ))}
          </div>
        </Modal>
      )}
      {blocker.state === "blocked" && (
        <Modal
          title="Sua revisão ainda não foi salva"
          description="Salve para confirmar as caixas ou descarte as alterações para continuar."
          onClose={() => blocker.reset?.()}
        >
          <div className="modal-actions">
            <Button variant="secondary" onClick={() => blocker.reset?.()}>
              Continuar editando
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                dirtyRef.current = false;
                blocker.proceed?.();
              }}
            >
              Descartar e sair
            </Button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function ToolButton({
  children,
  active = false,
  disabled = false,
  onClick,
  title,
}: {
  children: React.ReactNode;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  title: string;
}) {
  return (
    <button
      className={`tool-button ${active ? "active" : ""}`}
      disabled={disabled}
      onClick={onClick}
      title={title}
      aria-label={title}
    >
      {children}
    </button>
  );
}
