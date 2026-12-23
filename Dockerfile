FROM node:24-bookworm-slim AS web
WORKDIR /build
COPY ui/package*.json ./
RUN npm ci
COPY ui/ ./
RUN npm run build

FROM python:3.12-slim-trixie
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 OPENBLAS_NUM_THREADS=1
WORKDIR /app
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ffmpeg cifs-utils nfs-common \
    && mkdir -p /mnt/nas \
    && rm -rf /var/lib/apt/lists/*
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY fpv/ fpv/
COPY --from=web /build/dist /app/web
EXPOSE 8000
CMD ["uvicorn", "fpv.api:app", "--host", "0.0.0.0", "--port", "8000"]
