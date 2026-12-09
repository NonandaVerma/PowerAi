FROM python:3.12-slim
WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends git curl build-essential && rm -rf /var/lib/apt/lists/*

COPY services/ai-engine/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY services/ai-engine ./

EXPOSE 8001
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8001"]
