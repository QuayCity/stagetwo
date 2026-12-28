# A Linux build agent with the .NET 8 SDK and sqlcmd.
FROM mcr.microsoft.com/dotnet/sdk:8.0 AS dotnet
FROM jenkins/inbound-agent:latest-jdk21
USER root
COPY --from=dotnet /usr/share/dotnet /usr/share/dotnet
RUN apt-get update \
 && apt-get install -y --no-install-recommends curl bzip2 ca-certificates $(apt-cache search --names-only '^libicu[0-9]+$' | cut -d' ' -f1) \
 && rm -rf /var/lib/apt/lists/* \
 && ln -s /usr/share/dotnet/dotnet /usr/local/bin/dotnet \
 && curl -fsSL https://github.com/microsoft/go-sqlcmd/releases/latest/download/sqlcmd-linux-amd64.tar.bz2 | tar xj -C /usr/local/bin sqlcmd \
 && mkdir /deploy && chown jenkins:jenkins /deploy
ENV DOTNET_CLI_TELEMETRY_OPTOUT=1 \
    DOTNET_NOLOGO=1 \
    MSBUILDDISABLENODEREUSE=1
COPY --chmod=755 start.sh /usr/local/bin/start-agent
USER jenkins
ENTRYPOINT ["/usr/local/bin/start-agent"]
