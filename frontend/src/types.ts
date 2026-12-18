export type User = {
  id: string;
  name: string;
  email: string;
  is_admin: boolean;
  active: boolean;
};
export type Project = {
  id: string;
  name: string;
  description: string;
  owner_id: string;
  archived: boolean;
  prompt: string;
  can_manage: boolean;
  total: number;
  annotated: number;
  suggested: number;
  pending: number;
  created_at: number;
};
export type Label = {
  id: string;
  name: string;
  color: string;
  class_index: number;
  archived: boolean;
  hotkey: string | null;
};
export type Box = {
  id: string;
  label_id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  confidence?: number;
};
export type ImageRecord = {
  id: string;
  project_id: string;
  relative_path: string;
  width: number;
  height: number;
  status: string;
  revision: number;
  synced_revision: number;
  has_predictions?: boolean;
  updated_at: number;
};
export type Prediction = {
  id: string;
  job_id: string;
  source: string;
  boxes: Box[];
  created_at: number;
};
export type ImageDetail = ImageRecord & {
  boxes: Box[];
  predictions: Prediction[];
  previous_id: string | null;
  next_id: string | null;
  ordinal: number;
};
export type ImagePage = {
  items: ImageRecord[];
  total: number;
  page: number;
  size: number;
};
export type DetectionModel = {
  id: string;
  name: string;
  filename: string;
  classes: Record<string, string>;
  status: string;
  error: string | null;
};
export type Binding = {
  model: DetectionModel;
  mapping: Record<string, string>;
};
export type Job = {
  id: string;
  project_id: string;
  kind: string;
  status: string;
  total: number;
  completed: number;
  failed: number;
  cancel_requested: boolean;
  error: string | null;
  config: Record<string, unknown>;
  created_at: number;
  finished_at: number | null;
  imported?: number;
  duplicates?: number;
  skipped?: number;
  errors?: { image_id: string | null; path: string; error: string }[];
};
export type Me = {
  user: User;
  capabilities: {
    openai: boolean;
    gemini: boolean;
    claude: boolean;
    openai_model: string;
    upload_max_mb: number;
    zip_max_mb: number;
    project_max_images: number;
  };
};
