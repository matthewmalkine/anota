from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    database_url: str = "sqlite:///./anota.db"
    data_dir: Path = Path("./data")
    redis_url: str = "redis://localhost:6379/0"
    cookie_secure: bool = False
    session_hours: int = 24
    admin_email: str = "admin@anota.local"
    admin_password: str = ""
    admin_name: str = "Administrador"
    openai_api_key: str = ""
    openai_model: str = ""
    upload_max_mb: int = 25
    zip_max_mb: int = 1024
    zip_expanded_max_mb: int = 10240
    zip_max_entries: int = 20000
    model_max_mb: int = 1024
    image_max_pixels: int = 50_000_000
    project_max_images: int = 10_000
    task_eager: bool = False


settings = Settings()
