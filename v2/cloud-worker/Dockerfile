FROM mcr.microsoft.com/playwright/python:v1.61.0-noble

WORKDIR /app
COPY v2/cloud-worker/requirements.txt ./requirements.txt
RUN pip install --no-cache-dir -r requirements.txt
COPY v2/cloud-worker/cloud_service.py ./cloud_service.py
COPY v2/cloud-worker/consumer_job.py ./consumer_job.py
COPY v2/cloud-worker/account_recovery.py ./account_recovery.py
COPY v2/cloud-worker/lookup_jobs.py ./lookup_jobs.py
COPY v2/cloud-worker/recharge_push.py ./recharge_push.py
COPY v2/frontend/ ./frontend/
COPY v2/sync-client/platform_paths.py ./platform_paths.py
COPY v2/sync-client/scraper.py ./scraper.py
COPY v2/sync-client/sync_version.py ./sync_version.py
COPY v2/sync-client/work_guard.py ./work_guard.py

ENV PYTHONUNBUFFERED=1
CMD ["gunicorn", "--bind", "0.0.0.0:10000", "--workers", "1", "--threads", "4", "--timeout", "900", "cloud_service:app"]
