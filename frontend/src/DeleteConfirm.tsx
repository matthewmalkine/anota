import { useState } from "react";
import { Trash2 } from "lucide-react";
import { api, errorMessage } from "./api";
import { Button, Modal, useToast } from "./ui";

export function DeleteConfirm({
  name,
  kind,
  detail,
  endpoint,
  requireName = false,
  onClose,
  onDeleted,
}: {
  name: string;
  kind: string;
  detail: string;
  endpoint: string;
  requireName?: boolean;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const close = () => {
    if (!busy) onClose();
  };
  const confirm = async () => {
    setBusy(true);
    try {
      await api(endpoint, { method: "DELETE" });
      toast(`${kind} excluído com sucesso.`);
      onDeleted();
    } catch (error) {
      toast(errorMessage(error), true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={`Excluir ${kind.toLowerCase()}?`} onClose={close}>
      <p>
        <strong>{name}</strong> será excluído permanentemente. {detail}
      </p>
      {requireName && (
        <label>
          Digite o nome do projeto para confirmar
          <input
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            autoComplete="off"
          />
        </label>
      )}
      <div className="modal-actions">
        <Button variant="secondary" onClick={close} disabled={busy}>
          Cancelar
        </Button>
        <Button
          variant="danger"
          onClick={() => void confirm()}
          busy={busy}
          disabled={requireName && typed !== name}
        >
          <Trash2 size={16} /> Excluir permanentemente
        </Button>
      </div>
    </Modal>
  );
}
