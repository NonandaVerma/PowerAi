from dataclasses import dataclass
from typing import Optional
import httpx
from app.core.config import settings


@dataclass
class LlmResponse:
    content: str
    provider: str
    model: str


class ModelRouter:
    """Model-agnostic LLM provider abstraction with task-tier selection & fallback."""

    def configured_providers(self, allow_external_llm: bool = True) -> list[str]:
        providers: list[str] = []
        if allow_external_llm:
            if settings.gemini_api_key:
                providers.append("gemini")
            if settings.anthropic_api_key:
                providers.append("anthropic")
            if settings.openai_api_key:
                providers.append("openai")
        if settings.local_llm_base_url:
            providers.append("local")
        return providers

    async def complete(
        self,
        prompt: str,
        system_prompt: str = "",
        tier: str = "reasoning",
        allow_external_llm: bool = True,
    ) -> Optional[LlmResponse]:
        order = self._select_order(tier, allow_external_llm)
        for provider in order:
            try:
                if provider == "gemini":
                    return await self._call_gemini(prompt, system_prompt, tier)
                if provider == "anthropic":
                    return await self._call_anthropic(prompt, system_prompt, tier)
                if provider == "openai":
                    return await self._call_openai(prompt, system_prompt, tier)
                if provider == "local":
                    return await self._call_local(prompt, system_prompt)
            except Exception:
                continue
        return None

    def _select_order(self, tier: str, allow_external_llm: bool) -> list[str]:
        available = set(self.configured_providers(allow_external_llm))
        if tier == "coding":
            preferred = ["anthropic", "gemini", "openai", "local"]
        elif tier == "fast":
            preferred = ["gemini", "openai", "anthropic", "local"]
        else:
            preferred = ["gemini", "anthropic", "openai", "local"]
        return [p for p in preferred if p in available]

    async def _call_gemini(self, prompt: str, system_prompt: str, tier: str) -> LlmResponse:
        model = "gemini-2.5-flash" if tier == "fast" else "gemini-2.5-pro"
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
        payload = {
            "contents": [{"role": "user", "parts": [{"text": prompt}]}],
            "generationConfig": {"temperature": 0.2},
        }
        if system_prompt:
            payload["systemInstruction"] = {"parts": [{"text": system_prompt}]}

        async with httpx.AsyncClient(timeout=45.0) as client:
            resp = await client.post(url, params={"key": settings.gemini_api_key}, json=payload)
            resp.raise_for_status()
            data = resp.json()
            text = data["candidates"][0]["content"]["parts"][0]["text"]
            return LlmResponse(content=text, provider="gemini", model=model)

    async def _call_anthropic(self, prompt: str, system_prompt: str, tier: str) -> LlmResponse:
        model = "claude-3-5-haiku-latest" if tier == "fast" else "claude-3-7-sonnet-latest"
        headers = {
            "x-api-key": settings.anthropic_api_key,
            "anthropic-version": "2023-06-01",
            "content-type": "application/json",
        }
        payload = {
            "model": model,
            "max_tokens": 2048,
            "system": system_prompt,
            "messages": [{"role": "user", "content": prompt}],
        }
        async with httpx.AsyncClient(timeout=45.0) as client:
            resp = await client.post("https://api.anthropic.com/v1/messages", headers=headers, json=payload)
            resp.raise_for_status()
            data = resp.json()
            text = data["content"][0]["text"]
            return LlmResponse(content=text, provider="anthropic", model=model)

    async def _call_openai(self, prompt: str, system_prompt: str, tier: str) -> LlmResponse:
        model = "gpt-4o-mini" if tier == "fast" else "gpt-4o"
        headers = {
            "Authorization": f"Bearer {settings.openai_api_key}",
            "Content-Type": "application/json",
        }
        messages = []
        if system_prompt:
            messages.append({"role": "system", "content": system_prompt})
        messages.append({"role": "user", "content": prompt})
        async with httpx.AsyncClient(timeout=45.0) as client:
            resp = await client.post(
                "https://api.openai.com/v1/chat/completions",
                headers=headers,
                json={"model": model, "messages": messages, "temperature": 0.2},
            )
            resp.raise_for_status()
            data = resp.json()
            text = data["choices"][0]["message"]["content"]
            return LlmResponse(content=text, provider="openai", model=model)

    async def _call_local(self, prompt: str, system_prompt: str) -> LlmResponse:
        base = settings.local_llm_base_url.rstrip("/")
        model = settings.local_llm_model
        messages = []
        if system_prompt:
            messages.append({"role": "system", "content": system_prompt})
        messages.append({"role": "user", "content": prompt})
        async with httpx.AsyncClient(timeout=60.0) as client:
            resp = await client.post(
                f"{base}/chat/completions",
                json={"model": model, "messages": messages, "temperature": 0.2},
            )
            resp.raise_for_status()
            data = resp.json()
            text = data["choices"][0]["message"]["content"]
            return LlmResponse(content=text, provider="local", model=model)


model_router = ModelRouter()
