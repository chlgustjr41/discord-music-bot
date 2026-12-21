# Pinned by version AND digest: a rebuild gets these exact bytes, not whatever
# the tag points at that day. Bump deliberately (scripts/lock-deps.sh says how).
FROM python:3.11.18-slim@sha256:d53230baf257e695b3d3096b8bfe47bb24ebde171eb74b9d3c5164cf017849cf
WORKDIR /app
COPY pyproject.toml constraints.txt ./
COPY src ./src
# Dependencies are installed as root, BEFORE the switch to the runtime user:
# site-packages stays root-owned, so the running process cannot modify its
# own code. pip byte-compiles here, at build time.
# constraints.txt fixes the version of every package, direct and indirect.
RUN pip install --no-cache-dir -c constraints.txt .
# Unprivileged runtime user with a FIXED uid/gid. Fixed because host-side
# file permissions key on the number: the Firebase service-account file that
# compose bind-mounts read-only must be readable by uid 10001.
RUN groupadd --system --gid 10001 app \
 && useradd --system --uid 10001 --gid 10001 --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin app
# The one directory the process may write to: the track catalog's SQLite
# file (CATALOG_PATH). Created HERE, owned by the runtime user, because a
# named volume mounted on it takes its ownership from the image the first
# time — no chown on the host is ever needed.
RUN mkdir /data && chown 10001:10001 /data
# Unbuffered logs so `docker logs` is real-time. No bytecode writes at
# runtime: the container's root filesystem is read-only (deploy/docker-compose.yml).
ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1
USER 10001:10001
CMD ["python", "-m", "jacky"]
