# Local reproducibility image, not a production worker deployment configuration.
FROM python:3.12-slim-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends libgomp1 libgl1 && rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir numpy==2.3.4 trimesh==5.2.0 open3d==0.19.0 scipy==1.16.3 networkx==3.5 psycopg[binary]==3.2.12 boto3==1.40.61 httpx==0.28.1
ENV PYTHONPATH=/workspace/AI/mesh_measurement:/workspace/backend/worker
WORKDIR /workspace/AI/mesh_measurement
