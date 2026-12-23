# Pinned by version AND digest. The floating `:4` tag moved under a rebuild on
# 2026-12-20 and took production from Lavalink 4.2.2 to 4.3.0 unasked. Bump
# deliberately: change both parts, read the release notes, then deploy.
FROM ghcr.io/lavalink-devs/lavalink:4.3.0@sha256:8fa81eeb4d7599536a4dfc2a4f1faab1b963280f63ae8c96805bc48672a85a8d
USER root
COPY application.yml.tmpl /opt/Lavalink/application.yml.tmpl
COPY entrypoint.sh /opt/Lavalink/entrypoint.sh
RUN chmod +x /opt/Lavalink/entrypoint.sh
# Create the plugins dir in the IMAGE, owned by the runtime user. Docker seeds
# a new named volume from the image path and copies its ownership — but only
# if the path exists. Without this the volume is created root-owned and the
# unprivileged process cannot write the plugin jar into it.
RUN mkdir -p /opt/Lavalink/plugins && chown lavalink:lavalink /opt/Lavalink/plugins
USER lavalink
ENTRYPOINT ["/opt/Lavalink/entrypoint.sh"]
