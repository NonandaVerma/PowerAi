import os
from pathlib import Path
from dotenv import load_dotenv
from pydantic import BaseModel

ROOT_ENV = Path(__file__).resolve().parents[3] / ".env"
if ROOT_ENV.exists():
    load_dotenv(ROOT_ENV)
load_dotenv()


class Settings(BaseModel):
    internal_service_token: str = os.getenv(
        "INTERNAL_SERVICE_TOKEN", "dev-internal-service-token-change-in-production"
    )
    gemini_api_key: str = os.getenv("GEMINI_API_KEY", "")
    anthropic_api_key: str = os.getenv("ANTHROPIC_API_KEY", "")
    openai_api_key: str = os.getenv("OPENAI_API_KEY", "")
    local_llm_base_url: str = os.getenv("LOCAL_LLM_BASE_URL", "")
    local_llm_model: str = os.getenv("LOCAL_LLM_MODEL", "llama3.1")
    workspace_root: Path = Path(os.getenv("WORKSPACE_ROOT", "./workspaces")).resolve()
    sandbox_image: str = os.getenv("SANDBOX_IMAGE", "powerai-sandbox-runner:latest")
    sandbox_timeout_seconds: int = int(os.getenv("SANDBOX_TIMEOUT_SECONDS", "120"))


settings = Settings()
settings.workspace_root.mkdir(parents=True, exist_ok=True)
