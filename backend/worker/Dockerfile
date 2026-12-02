FROM python:3.12-slim-bookworm
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PYTHONPATH=/app/backend/worker:/app/AI/mesh_measurement:/app/AI/nl3d_cpu
RUN apt-get update \
    && apt-get install -y --no-install-recommends libgomp1 libgl1 libglib2.0-0 \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --create-home --uid 10001 worker
COPY backend/worker/requirements.txt backend/worker/requirements.txt
COPY AI/mesh_measurement/requirements*.txt AI/mesh_measurement/
COPY AI/nl3d_cpu/requirements.txt AI/nl3d_cpu/requirements.txt
ARG PIP_CACHE_SCOPE=local
RUN --mount=type=cache,id=d110-pip-${PIP_CACHE_SCOPE},target=/root/.cache/pip \
    pip install --only-binary=:all: -r backend/worker/requirements.txt -r AI/nl3d_cpu/requirements.txt
COPY backend/worker/analysis_worker/ backend/worker/analysis_worker/
COPY backend/worker/nl3d_worker/ backend/worker/nl3d_worker/
COPY AI/mesh_measurement/mesh_measurement/ AI/mesh_measurement/mesh_measurement/
COPY AI/nl3d_cpu/nl3d_cpu/ AI/nl3d_cpu/nl3d_cpu/
RUN python -c "import open3d, manifold3d, skimage; import analysis_worker.mesh_analyzer, nl3d_worker.child"
USER worker
WORKDIR /app/backend/worker
CMD ["python", "-m", "analysis_worker"]
